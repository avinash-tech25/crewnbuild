"""Who may buy what, for which project, from which supplier, and the server-side cart
(ported from the old cart_service.py and cart_repository.py).

A House Owner orders for a project they own, from a supplier who accepted their request
(for that project, when ordering), or, on a Self Construction project, from a supplier
serving its location. A Site Engineer orders directly from suppliers for a project they
are actively assigned to, and only from the suppliers allowed on that project: those the
builder assigned to it (an ACTIVE project_supplier_assignments row), and on a Self
Construction project also those who accepted the House Owner's request for it. A buyer
only reaches their own cart lines.
"""

import uuid
from typing import Any

from fastapi import HTTPException
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.modules.identity.models import ROLE_ENGINEER, ROLE_OWNER, ROLE_SUPPLIER, User
from app.modules.marketplace.listings import ensure_catalog_listing, tiers_for, unit_price_for
from app.modules.marketplace.models import CartItem, SupplierProduct
from app.modules.projects.access import engineer_has_project_access
from app.modules.projects.models import Project, ProjectRequest, ProjectSupplier

BUYER_ROLES = {ROLE_OWNER, ROLE_ENGINEER}
OWNER_SUPPLIER_REQUEST_TYPES = ["OWNER_TO_SUPPLIER", "SUPPLIER_TO_OWNER"]
SELF_CONSTRUCTION = "SELF_CONSTRUCTION"
ENGINEER_NOT_ASSIGNED = "Only an actively assigned Site Engineer can order for this project."
SUPPLIER_NOT_ASSIGNED = "Ask your builder to assign a supplier to this project."


def ensure_buyer(user: User) -> None:
    if user.role not in BUYER_ROLES:
        raise HTTPException(status_code=403, detail="Only a House Owner or Site Engineer can use a cart.")


def ensure_buyer_project_access(database: Session, project_id: uuid.UUID, user: User) -> Project:
    """A House Owner must own the project; a Site Engineer must be actively assigned."""
    project = database.get(Project, project_id)
    if not project:
        raise HTTPException(status_code=404, detail="Project not found")
    if user.role == ROLE_OWNER:
        if project.owner_id != user.id:
            raise HTTPException(status_code=403, detail="You can only order materials for your own project.")
        return project
    if user.role == ROLE_ENGINEER and engineer_has_project_access(database, project_id, user.id):
        return project
    raise HTTPException(status_code=403, detail=ENGINEER_NOT_ASSIGNED)


def owner_accepted_supplier_ids(
    database: Session, owner_id: uuid.UUID, project_id: uuid.UUID | None = None
) -> set[uuid.UUID]:
    """Suppliers with an accepted request to or from this House Owner (for this project,
    when one is given)."""
    statement = select(ProjectRequest.sender_id, ProjectRequest.receiver_id).where(
        ProjectRequest.status == "accepted",
        ProjectRequest.request_type.in_(OWNER_SUPPLIER_REQUEST_TYPES),
        or_(ProjectRequest.sender_id == owner_id, ProjectRequest.receiver_id == owner_id),
    )
    if project_id is not None:
        statement = statement.where(ProjectRequest.project_id == project_id)
    accepted = set()
    for sender_id, receiver_id in database.execute(statement).all():
        accepted.add(receiver_id if sender_id == owner_id else sender_id)
    accepted.discard(owner_id)
    return accepted


def engineer_supplier_ids(database: Session, engineer: User, project_id: uuid.UUID | None) -> set[uuid.UUID]:
    """The suppliers a Site Engineer may order from for this project: none without a
    project or an active assignment to it; else the suppliers the builder assigned to the
    project, and on a Self Construction project the House Owner's accepted suppliers."""
    if project_id is None or not engineer_has_project_access(database, project_id, engineer.id):
        return set()
    allowed = set(
        database.scalars(
            select(ProjectSupplier.supplier_id).where(
                ProjectSupplier.project_id == project_id, ProjectSupplier.status == "ACTIVE"
            )
        ).all()
    )
    project = database.get(Project, project_id)
    if project is not None and project.construction_type == SELF_CONSTRUCTION:
        allowed |= owner_accepted_supplier_ids(database, project.owner_id, project_id)
    return allowed


def approved_supplier_ids_for(
    database: Session, user: User, project_id: uuid.UUID | None = None
) -> list[uuid.UUID] | None:
    """The suppliers this buyer may shop from; None for a role with no restriction."""
    if user.role == ROLE_OWNER:
        return sorted(owner_accepted_supplier_ids(database, user.id, project_id))
    if user.role == ROLE_ENGINEER:
        return sorted(engineer_supplier_ids(database, user, project_id))
    return None


def serves_self_construction_project(
    database: Session, user: User, supplier_id: uuid.UUID, project_id: uuid.UUID | None
) -> bool:
    """Whether this supplier serves this House Owner's Self Construction project: the
    same locality rule as /suppliers/nearby (pincode in India, else the country)."""
    if user.role != ROLE_OWNER or project_id is None:
        return False
    project = database.get(Project, project_id)
    if not project or project.owner_id != user.id or project.construction_type != SELF_CONSTRUCTION:
        return False
    supplier = database.get(User, supplier_id)
    if not supplier or supplier.role != ROLE_SUPPLIER:
        return False
    country = (project.project_country or "").strip()
    if country and country != "India":
        return supplier.country_code == country
    if not project.pincode or supplier.pincode != project.pincode:
        return False
    return not country or supplier.country_code == country


def ensure_supplier_approved(
    database: Session, user: User, supplier_id: uuid.UUID, project_id: uuid.UUID | None = None
) -> None:
    """Refuse a purchase from a supplier who has not accepted this buyer."""
    allowed = approved_supplier_ids_for(database, user, project_id)
    if allowed is None or supplier_id in allowed:
        return
    if serves_self_construction_project(database, user, supplier_id, project_id):
        return
    if user.role == ROLE_ENGINEER:
        raise HTTPException(status_code=403, detail=SUPPLIER_NOT_ASSIGNED)
    raise HTTPException(
        status_code=403, detail="You can order from this supplier once they have accepted your request."
    )


# ---- the cart ----


class CartService:
    def __init__(self, database: Session) -> None:
        self.database = database

    def items_for(self, user: User, project_id: uuid.UUID | None = None) -> list[CartItem]:
        """One project's basket; without a project there is nothing to show."""
        if project_id is None:
            return []
        return list(
            self.database.scalars(
                select(CartItem)
                .where(CartItem.user_id == user.id, CartItem.project_id == project_id)
                .order_by(CartItem.created_at, CartItem.id)
            ).all()
        )

    def get_published_product(self, product_id: uuid.UUID) -> SupplierProduct:
        product = self.database.scalars(
            select(SupplierProduct).where(SupplierProduct.id == product_id, SupplierProduct.is_published.is_(True))
        ).first()
        if not product:
            raise HTTPException(status_code=404, detail="Product not found")
        # Only a listing of an active Master Catalog product enters a cart (added or changed).
        ensure_catalog_listing(self.database, product)
        return product

    def add_item(self, user: User, project_id: uuid.UUID, product_id: uuid.UUID, quantity: float) -> CartItem:
        ensure_buyer(user)
        if quantity <= 0:
            raise HTTPException(status_code=400, detail="Enter a quantity greater than zero.")
        project = ensure_buyer_project_access(self.database, project_id, user)
        product = self.get_published_product(product_id)
        ensure_supplier_approved(self.database, user, product.supplier_id, project.id)

        existing = self.database.scalars(
            select(CartItem).where(
                CartItem.user_id == user.id, CartItem.project_id == project.id, CartItem.product_id == product_id
            )
        ).first()
        wanted = (existing.quantity if existing else 0) + quantity
        self.check_stock(product, wanted)
        if existing:
            existing.quantity = wanted
            item = existing
        else:
            item = CartItem(
                user_id=user.id,
                project_id=project.id,
                supplier_id=product.supplier_id,
                product_id=product.id,
                quantity=quantity,
            )
            self.database.add(item)
        self.database.commit()
        self.database.refresh(item)
        return item

    def set_quantity(self, user: User, item_id: uuid.UUID, quantity: float) -> CartItem:
        ensure_buyer(user)
        item = self.owned_item(user, item_id)
        if quantity <= 0:
            raise HTTPException(status_code=400, detail="Enter a quantity greater than zero.")
        ensure_supplier_approved(self.database, user, item.supplier_id, item.project_id)
        self.check_stock(self.get_published_product(item.product_id), quantity)
        item.quantity = quantity
        self.database.commit()
        self.database.refresh(item)
        return item

    def remove_item(self, user: User, item_id: uuid.UUID) -> None:
        ensure_buyer(user)
        self.database.delete(self.owned_item(user, item_id))
        self.database.commit()

    def clear(self, user: User, project_id: uuid.UUID | None = None) -> None:
        """Empty one project's basket, never every project's at once."""
        ensure_buyer(user)
        if project_id is None:
            return
        for item in self.items_for(user, project_id):
            self.database.delete(item)
        self.database.commit()

    def owned_item(self, user: User, item_id: uuid.UUID) -> CartItem:
        item = self.database.scalars(
            select(CartItem).where(CartItem.id == item_id, CartItem.user_id == user.id)
        ).first()
        if not item:
            raise HTTPException(status_code=404, detail="Cart item not found")
        return item

    def check_stock(self, product: SupplierProduct, wanted: float) -> None:
        if product.quantity <= 0:
            raise HTTPException(status_code=409, detail=f"{product.name} is out of stock")
        if wanted > product.quantity:
            raise HTTPException(
                status_code=409, detail=f"Only {product.quantity:g} {product.unit} of {product.name} are available."
            )


def cart_item_payload(database: Session, item: CartItem) -> dict[str, Any]:
    product = database.get(SupplierProduct, item.product_id)
    supplier = database.get(User, item.supplier_id)
    # The unit price for this quantity, computed here, never taken from the browser.
    line_price, tier = (
        unit_price_for(product, item.quantity, tiers_for(database, product.id)) if product else (0.0, None)
    )
    return {
        "id": item.id,
        "product_id": item.product_id,
        "supplier_id": item.supplier_id,
        "supplier_name": supplier.name if supplier else "",
        "store_name": supplier.supplier_profile.store_name if supplier and supplier.supplier_profile else "",
        "name": product.name if product else "",
        "brand": product.brand if product else None,
        "category": product.category if product else None,
        "image_url": product.display_image_url if product else None,
        "unit": product.unit if product else "",
        "size": product.size if product else None,
        "price": line_price,
        "normal_price": float(product.price or 0) if product else 0,
        "bulk_tier": tier,
        "available_quantity": product.quantity if product else 0,
        "quantity": item.quantity,
        "line_total": round(line_price * item.quantity, 2),
    }


def cart_payload(database: Session, items: list[CartItem]) -> dict[str, Any]:
    lines = [cart_item_payload(database, item) for item in items]
    suppliers: dict[Any, dict[str, Any]] = {}
    for line in lines:
        group = suppliers.setdefault(
            line["supplier_id"],
            {
                "supplier_id": line["supplier_id"],
                "supplier_name": line["supplier_name"],
                "store_name": line["store_name"],
                "items": [],
                "total": 0,
            },
        )
        group["items"].append(line)
        group["total"] = round(group["total"] + line["line_total"], 2)
    return {
        "items": lines,
        "suppliers": list(suppliers.values()),
        "item_count": len(lines),
        "total": round(sum(line["line_total"] for line in lines), 2),
    }
