import pyotp
from fastapi.testclient import TestClient
from app.main import app
from app.security.auth_and_rls import hash_password, verify_password, verify_totp

client = TestClient(app)


def test_argon2id_hashing():
    hashed = hash_password("Enterprise-S3cur3-Pass!")
    assert hashed.startswith("$argon2id$")
    assert verify_password("Enterprise-S3cur3-Pass!", hashed) is True
    assert verify_password("wrong-password", hashed) is False


def test_totp_verification():
    secret = pyotp.random_base32()
    code = pyotp.TOTP(secret).now()
    assert verify_totp(secret, code) is True
    assert verify_totp(secret, "000000") is False


def test_health_endpoint_no_secrets():
    resp = client.get("/health")
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "ok"
    assert "DATABASE_URL" not in str(body)
