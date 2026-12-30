from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel
from sqlalchemy.orm import Session
from typing import Optional

from app.core.config import settings
from app.core.database import get_db
from app.core.security import (
    hash_password,
    verify_password,
    create_access_token,
    get_current_user,
    seed_user_defaults
)
from app.models.user import User
from app.services.whatsapp_client import whatsapp_client

router = APIRouter(prefix="/auth", tags=["Authentication"])

class RegisterRequest(BaseModel):
    name: str
    email: str
    password: str

class LoginRequest(BaseModel):
    email: str
    password: str

def serialize_user(user: User) -> dict:
    return {
        "id": user.id,
        "name": user.name,
        "email": user.email,
        "role": user.role,
        "whatsapp_session_id": user.whatsapp_session_id,
        "created_at": user.created_at.isoformat() if user.created_at else None
    }

@router.post("/register")
def register(req: RegisterRequest, db: Session = Depends(get_db)):
    name = (req.name or "").strip()
    email = (req.email or "").strip().lower()
    password = req.password or ""

    if len(name) < 2:
        raise HTTPException(status_code=400, detail="Please enter your full name (at least 2 characters).")
    if "@" not in email or "." not in email.split("@")[-1]:
        raise HTTPException(status_code=400, detail="Please enter a valid email address.")
    if len(password) < 6:
        raise HTTPException(status_code=400, detail="Password must be at least 6 characters long.")

    existing = db.query(User).filter(User.email == email).first()
    if existing:
        raise HTTPException(status_code=400, detail="An account with this email already exists. Please log in.")

    # First registered account OR any configured ADMIN_EMAILS automatically becomes Admin
    is_first_user = db.query(User).count() == 0
    is_configured_admin = email in settings.admin_email_set
    role = "ADMIN" if (is_first_user or is_configured_admin) else "USER"

    user = User(
        name=name,
        email=email,
        password_hash=hash_password(password),
        role=role,
        is_active=True
    )
    db.add(user)
    db.commit()
    db.refresh(user)

    # Seed default tags & starter templates for this user
    seed_user_defaults(db, user.id)

    token = create_access_token(user.id, user.email, user.role)
    return {
        "access_token": token,
        "token_type": "bearer",
        "user": serialize_user(user)
    }

@router.post("/login")
def login(req: LoginRequest, db: Session = Depends(get_db)):
    email = (req.email or "").strip().lower()
    password = req.password or ""

    user = db.query(User).filter(User.email == email).first()
    if not user or not verify_password(password, user.password_hash):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid email or password."
        )
    if not user.is_active:
        raise HTTPException(status_code=403, detail="Your account has been disabled.")

    # Ensure configured ADMIN_EMAILS always have ADMIN role
    if email in settings.admin_email_set and user.role != "ADMIN":
        user.role = "ADMIN"
        db.commit()
        db.refresh(user)

    token = create_access_token(user.id, user.email, user.role)
    return {
        "access_token": token,
        "token_type": "bearer",
        "user": serialize_user(user)
    }

@router.get("/me")
def get_me(current_user: User = Depends(get_current_user)):
    return serialize_user(current_user)

@router.get("/users")
async def list_users(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    if current_user.role != "ADMIN":
        raise HTTPException(status_code=403, detail="Admin access required.")

    users = db.query(User).order_by(User.id.asc()).all()
    sessions_info = await whatsapp_client.list_sessions()
    session_map = {s["sessionId"]: s for s in sessions_info.get("sessions", [])}

    return {
        "total": len(users),
        "users": [
            {
                **serialize_user(u),
                "whatsapp": session_map.get(u.whatsapp_session_id, {
                    "status": "DISCONNECTED",
                    "isConnected": False,
                    "user": None
                })
            }
            for u in users
        ]
    }
