"""The reviewed list of API routes that answer without a session (AZ-01).

Every other route of a module router requires a live session; app.api.v1.router mounts
each module router with that check. Paths are as registered, without /api/v1. Adding a
route here is a security decision: it must be reviewed.
"""

PUBLIC_ROUTES: frozenset[tuple[str, str]] = frozenset(
    {
        # Sign-up, sign-in and the codes they need
        ("POST", "/auth/signup"),
        ("POST", "/auth/login"),
        ("POST", "/auth/refresh"),
        ("POST", "/auth/logout"),
        ("POST", "/auth/email/send-code"),
        ("POST", "/auth/email/verify-code"),
        ("GET", "/auth/phone/config"),
        ("POST", "/auth/phone/send-code"),
        ("POST", "/auth/phone/verify-code"),
        ("POST", "/auth/phone/login/send-code"),
        ("POST", "/auth/phone/login/verify-code"),
        ("POST", "/auth/password/forgot"),
        ("POST", "/auth/password/verify-code"),
        ("POST", "/auth/password/reset"),
        ("GET", "/auth/recovery/config"),
        # Google and Microsoft sign-in (the start link connects a provider when a
        # session is present, and signs in or registers when not)
        ("GET", "/auth/oauth/google/start"),
        ("GET", "/auth/oauth/google/callback"),
        ("GET", "/auth/oauth/microsoft/start"),
        ("GET", "/auth/oauth/microsoft/callback"),
        # India Post pincode lookup (the sign-up and estimate screens use it signed out)
        ("GET", "/locations/pincode/{pincode}"),
        # The public Delete Account page: its settings, and the retired request form (410)
        ("GET", "/account-deletion-requests/config"),
        ("POST", "/account-deletion-requests"),
        # Contact & Support: open to visitors; a signed-in person is recognised
        ("GET", "/support/config"),
        ("POST", "/support/tickets"),
        ("GET", "/report-categories"),
        ("POST", "/contact"),
        # Content shown before sign-in: estimate calculators, ads, the Vastu tool
        ("POST", "/estimates/calculate"),
        ("POST", "/estimates/public-calculate"),
        ("GET", "/ads"),
        ("POST", "/ads/{advert_id}/event"),
        ("GET", "/ads/{advert_id}/image"),
        ("GET", "/ad-placements"),
        ("POST", "/vastu/plan-analysis"),
        # A property's shared address (/property/SE-<code>): the preview of a published
        # listing for sale and its photos, without address, seller, contact or ids
        ("GET", "/property-listings/public/{reference}"),
        ("GET", "/property-listings/public/{reference}/photos/{position}"),
        # General weather for the public pages: coordinates in, nothing stored
        ("GET", "/weather/public"),
        ("GET", "/weather/public/places"),
        ("GET", "/weather/public/describe"),
        # Viswa, the help assistant: visitors get help and the cost estimate (no account data);
        # a signed-in person is recognised from the session and gets their own data
        ("GET", "/assistant/welcome"),
        ("GET", "/assistant/health"),
        ("POST", "/assistant/chat"),
        # The media gateway's own authentication callback: called by the gateway on this
        # machine, not by browsers, so it has no session; it answers 404 to any caller
        # that is not loopback and checks the playback token or gateway secret itself.
        ("POST", "/internal/cctv/media-gateway/auth"),
    }
)


def is_public(method: str, path: str) -> bool:
    return (method.upper(), path) in PUBLIC_ROUTES
