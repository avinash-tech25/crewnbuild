"""The product's name as users see it, for e-mails and messages.

In HTML e-mail bodies write it through ``html.escape`` (``Crew&amp;Build``); in subjects,
plain-text bodies and JSON messages it is written as is.
"""

from html import escape

BRAND_NAME = "Crew&Build"
PARTNER_PRODUCT_NAME = f"{BRAND_NAME} Partner"
BRAND_NAME_HTML = escape(BRAND_NAME)
