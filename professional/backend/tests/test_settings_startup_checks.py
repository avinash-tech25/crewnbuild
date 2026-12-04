import secrets
from typing import Any

import pytest

from app.core.config import InsecureConfigurationError, Settings, check_settings

PRODUCTION_DATABASE_URL = "postgresql+psycopg://crewnbuild_professional:real-password@db:5432/crewnbuild"


def production_settings(**overrides: Any) -> Settings:
    values: dict[str, Any] = {
        "environment": "production",
        "database_url": PRODUCTION_DATABASE_URL,
        "jwt_secret_key": secrets.token_urlsafe(64),
        "auth_cookie_secure": True,
        "frontend_origin": "https://app.example.in",
        "partner_handoff_private_key": make_handoff_private_key(),
    }
    values.update(overrides)
    return Settings(_env_file=None, **values)


def make_handoff_private_key() -> str:
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import ec

    key = ec.generate_private_key(ec.SECP256R1())
    return key.private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
    ).decode("ascii")


def test_valid_production_settings_start() -> None:
    check_settings(production_settings())


def test_environment_must_be_named() -> None:
    with pytest.raises(InsecureConfigurationError, match="ENVIRONMENT"):
        check_settings(production_settings(environment=""))


def test_staging_is_an_accepted_environment() -> None:
    check_settings(production_settings(environment="staging"))


@pytest.mark.parametrize(
    "flag",
    ["whatsapp_dev_otp_preview", "test_otp_login_enabled", "dev_account_recovery_enabled"],
)
def test_production_refuses_every_development_flag(flag: str) -> None:
    with pytest.raises(InsecureConfigurationError, match=flag.upper()):
        check_settings(production_settings(**{flag: True}))


def test_test_otp_login_is_allowed_in_staging_with_six_digit_codes() -> None:
    check_settings(
        production_settings(
            environment="staging",
            test_otp_login_enabled=True,
            test_owner_otp_code="123456",
            test_builder_otp_code="234567",
            test_admin_otp_code="345678",
            test_supplier_otp_code="456789",
            test_site_engineer_otp_code="567890",
        )
    )


@pytest.mark.parametrize(
    ("missing", "name"),
    [
        ("test_supplier_otp_code", "TEST_SUPPLIER_OTP_CODE"),
        ("test_site_engineer_otp_code", "TEST_SITE_ENGINEER_OTP_CODE"),
    ],
)
def test_test_otp_login_needs_the_supplier_and_site_engineer_codes(missing: str, name: str) -> None:
    codes = {
        "test_owner_otp_code": "123456",
        "test_builder_otp_code": "234567",
        "test_admin_otp_code": "345678",
        "test_supplier_otp_code": "456789",
        "test_site_engineer_otp_code": "567890",
    }
    codes[missing] = "12345"  # five digits
    with pytest.raises(InsecureConfigurationError, match=name):
        check_settings(production_settings(environment="staging", test_otp_login_enabled=True, **codes))


def test_test_otp_login_needs_six_digit_codes() -> None:
    with pytest.raises(InsecureConfigurationError, match="TEST_OWNER_OTP_CODE"):
        check_settings(production_settings(environment="staging", test_otp_login_enabled=True))


REQUIRED_TEST_CODES = {
    "test_owner_otp_code": "123456",
    "test_builder_otp_code": "234567",
    "test_admin_otp_code": "345678",
    "test_supplier_otp_code": "456789",
    "test_site_engineer_otp_code": "567890",
}


def test_the_equipment_and_labour_supplier_codes_are_optional() -> None:
    # Blank (left off) or six digits are both accepted.
    check_settings(production_settings(environment="staging", test_otp_login_enabled=True, **REQUIRED_TEST_CODES))
    check_settings(
        production_settings(
            environment="staging",
            test_otp_login_enabled=True,
            test_equipment_supplier_otp_code="678901",
            test_labour_supplier_otp_code="789012",
            **REQUIRED_TEST_CODES,
        )
    )


@pytest.mark.parametrize(
    ("setting", "name"),
    [
        ("test_equipment_supplier_otp_code", "TEST_EQUIPMENT_SUPPLIER_OTP_CODE"),
        ("test_labour_supplier_otp_code", "TEST_LABOUR_SUPPLIER_OTP_CODE"),
    ],
)
def test_an_optional_supplier_code_once_set_must_be_six_digits(setting: str, name: str) -> None:
    with pytest.raises(InsecureConfigurationError, match=name):
        check_settings(
            production_settings(
                environment="staging", test_otp_login_enabled=True, **{setting: "12345"}, **REQUIRED_TEST_CODES
            )
        )


def test_short_jwt_secret_is_refused() -> None:
    with pytest.raises(InsecureConfigurationError, match="too short"):
        check_settings(production_settings(jwt_secret_key="x" * 63))


def test_placeholder_jwt_secret_is_refused_everywhere() -> None:
    with pytest.raises(InsecureConfigurationError, match="placeholder"):
        check_settings(production_settings(environment="development", jwt_secret_key="change-me-" + "x" * 60))


def test_production_requires_the_handoff_key() -> None:
    with pytest.raises(InsecureConfigurationError, match="PARTNER_HANDOFF_PRIVATE_KEY"):
        check_settings(production_settings(partner_handoff_private_key=""))


def test_production_refuses_placeholder_database_password() -> None:
    url = "postgresql+psycopg://crewnbuild_professional:change-me@db:5432/crewnbuild"
    with pytest.raises(InsecureConfigurationError, match="DATABASE_URL"):
        check_settings(production_settings(database_url=url))


def test_database_url_must_use_psycopg_3() -> None:
    url = "postgresql+psycopg2://crewnbuild_professional:real-password@db:5432/crewnbuild"
    with pytest.raises(InsecureConfigurationError, match="psycopg 3"):
        check_settings(production_settings(database_url=url))


def test_production_refuses_a_placeholder_optional_secret() -> None:
    with pytest.raises(InsecureConfigurationError, match="GOOGLE_CLIENT_SECRET"):
        check_settings(production_settings(google_client_secret="change-me"))


def test_placeholder_optional_secret_counts_as_unset_outside_production() -> None:
    configured = check_settings(
        production_settings(environment="development", google_client_id="change-me", google_client_secret="change-me")
    )
    assert configured.google_client_id == ""
    assert configured.google_client_secret.get_secret_value() == ""


def test_secrets_never_appear_in_repr() -> None:
    configured = production_settings()
    assert configured.jwt_secret_key.get_secret_value() not in repr(configured)
    assert "real-password" not in repr(configured)


# ---- R6: production refuses every placeholder, naming the setting only ----


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("openai_api_key", "change-me-openai-key"),
        ("smtp_user", "change-me"),
        ("support_email", "change-me@example.in"),
        ("google_client_id", "change-me.apps.googleusercontent.com"),
    ],
)
def test_production_refuses_any_placeholder(field: str, value: str) -> None:
    with pytest.raises(InsecureConfigurationError) as error:
        check_settings(production_settings(**{field: value}))
    assert field.upper() in str(error.value)
    assert value not in str(error.value)
    # Away from production the same values do not stop the process.
    check_settings(production_settings(environment="development", auth_cookie_secure=False, **{field: value}))


def test_production_refuses_a_placeholder_database_password() -> None:
    with pytest.raises(InsecureConfigurationError, match=r"database password|DATABASE_URL"):
        check_settings(
            production_settings(
                database_url="postgresql+psycopg://crewnbuild_professional:change-me@db:5432/crewnbuild"
            )
        )


@pytest.mark.parametrize(
    ("overrides", "named"),
    [
        ({"debug": True}, "DEBUG"),
        ({"auth_cookie_secure": False}, "AUTH_COOKIE_SECURE"),
        ({"test_otp_login_enabled": True}, "TEST_OTP_LOGIN_ENABLED"),
    ],
)
def test_production_refuses_debug_insecure_cookies_mock_and_test_sign_in(overrides: dict, named: str) -> None:
    with pytest.raises(InsecureConfigurationError, match=named):
        check_settings(production_settings(**overrides))
