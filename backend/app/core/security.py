import hashlib
import hmac
import secrets
from datetime import datetime, timedelta
from typing import Optional
import jwt
from fastapi import Depends, HTTPException, Header, status
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.database import get_db
from app.models.user import User
from app.models.contact import ContactTag
from app.models.template import Template

PBKDF2_ITERATIONS = 260000
JWT_ALGORITHM = "HS256"

def hash_password(password: str) -> str:
    salt = secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), PBKDF2_ITERATIONS)
    return f"pbkdf2_sha256${PBKDF2_ITERATIONS}${salt}${dk.hex()}"

def verify_password(password: str, stored_hash: str) -> bool:
    try:
        parts = stored_hash.split("$")
        if len(parts) != 4 or parts[0] != "pbkdf2_sha256":
            return False
        iterations = int(parts[1])
        salt = parts[2]
        expected_hex = parts[3]
        dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), iterations)
        return hmac.compare_digest(dk.hex(), expected_hex)
    except Exception:
        return False

def create_access_token(user_id: int, email: str, role: str) -> str:
    expire = datetime.utcnow() + timedelta(minutes=settings.ACCESS_TOKEN_EXPIRE_MINUTES)
    payload = {
        "sub": str(user_id),
        "email": email,
        "role": role,
        "exp": expire
    }
    return jwt.encode(payload, settings.SECRET_KEY, algorithm=JWT_ALGORITHM)

def decode_access_token(token: str) -> Optional[dict]:
    try:
        return jwt.decode(token, settings.SECRET_KEY, algorithms=[JWT_ALGORITHM])
    except jwt.PyJWTError:
        return None

def extract_bearer_token(authorization: Optional[str]) -> Optional[str]:
    if not authorization:
        return None
    parts = authorization.strip().split(" ", 1)
    if len(parts) == 2 and parts[0].lower() == "bearer":
        return parts[1].strip()
    return None

def get_current_user(
    authorization: Optional[str] = Header(None),
    db: Session = Depends(get_db)
) -> User:
    token = extract_bearer_token(authorization)
    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required. Please log in."
        )
    payload = decode_access_token(token)
    if not payload or not payload.get("sub"):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired session token. Please log in again."
        )
    try:
        user_id = int(payload["sub"])
    except (ValueError, TypeError):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid session token.")

    user = db.query(User).filter(User.id == user_id, User.is_active == True).first()
    if not user:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Account not found or disabled."
        )
    return user

def get_optional_user(
    authorization: Optional[str] = Header(None),
    db: Session = Depends(get_db)
) -> Optional[User]:
    token = extract_bearer_token(authorization)
    if not token:
        return None
    payload = decode_access_token(token)
    if not payload or not payload.get("sub"):
        return None
    try:
        user_id = int(payload["sub"])
    except (ValueError, TypeError):
        return None
    return db.query(User).filter(User.id == user_id, User.is_active == True).first()

def seed_user_defaults(db: Session, user_id: int):
    """Seed starter tags and message templates for a newly registered user."""
    if db.query(ContactTag).filter(ContactTag.user_id == user_id).count() == 0:
        default_tags = [
            ContactTag(user_id=user_id, name="VIP Customer", color="#10b981"),
            ContactTag(user_id=user_id, name="Wholesale", color="#3b82f6"),
            ContactTag(user_id=user_id, name="Retail", color="#f59e0b"),
            ContactTag(user_id=user_id, name="Follow Up", color="#ec4899"),
            ContactTag(user_id=user_id, name="New Lead", color="#8b5cf6")
        ]
        db.add_all(default_tags)

    if db.query(Template).filter(Template.user_id == user_id).count() == 0:
        default_templates = [
            Template(
                user_id=user_id,
                name="Exclusive Product Offer",
                category="MARKETING",
                body_text="Hello {{Name}}! 👋\n\nExclusive offer for you! Get an additional {{Discount}} off on {{Product}} today.\n\n📍 Delivery available in {{City}}.\n\nReply 'YES' to claim your deal! ✨",
                variables=["Name", "Discount", "Product", "City"]
            ),
            Template(
                user_id=user_id,
                name="Order Ready for Dispatch",
                category="UTILITY",
                body_text="Hi {{Name}},\n\nYour order for {{Product}} is packed and ready for dispatch to {{City}}! 📦\n\nOur team will contact you shortly before delivery.",
                variables=["Name", "Product", "City"]
            ),
            Template(
                user_id=user_id,
                name="Festival Greeting & Voucher",
                category="MARKETING",
                body_text="Greetings {{Name}}! 🌟\n\nWishing you and your family a fantastic festive season. Here is a special {{Discount}} voucher on your next purchase of {{Product}}.\n\nValid across all {{City}} stores!",
                variables=["Name", "Discount", "Product", "City"]
            )
        ]
        db.add_all(default_templates)

    db.commit()
