from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from typing import Optional
from app.core.security import get_current_user
from app.models.user import User
from app.services.whatsapp_client import whatsapp_client

router = APIRouter(prefix="/whatsapp", tags=["WhatsApp Device"])

class SendTestRequest(BaseModel):
    phone: str
    message: str
    media_url: Optional[str] = None
    media_type: Optional[str] = None

class ToggleSimRequest(BaseModel):
    enable: Optional[bool] = None
    phone: Optional[str] = None
    name: Optional[str] = None

class PairCodeRequest(BaseModel):
    phone: str

@router.get("/status")
async def get_whatsapp_status(current_user: User = Depends(get_current_user)):
    """Retrieve WhatsApp connection status, QR code, and linked device profile for the logged-in user."""
    return await whatsapp_client.get_status(session_id=current_user.whatsapp_session_id)

@router.post("/send-test")
async def send_test_message(req: SendTestRequest, current_user: User = Depends(get_current_user)):
    """Send an immediate test WhatsApp message using the logged-in user's WhatsApp session."""
    res = await whatsapp_client.send_message(
        phone=req.phone,
        message=req.message,
        media_url=req.media_url,
        media_type=req.media_type,
        session_id=current_user.whatsapp_session_id
    )
    if not res.get("success"):
        raise HTTPException(status_code=400, detail=res.get("error", "Failed to send message"))
    return res

@router.post("/disconnect")
async def disconnect_whatsapp(current_user: User = Depends(get_current_user)):
    """Log out and disconnect the logged-in user's linked WhatsApp account."""
    return await whatsapp_client.disconnect(session_id=current_user.whatsapp_session_id)

@router.post("/pair-code")
async def request_pairing_code(req: PairCodeRequest, current_user: User = Depends(get_current_user)):
    """Request 8-character pairing code for the logged-in user."""
    res = await whatsapp_client.request_pairing_code(
        phone=req.phone,
        session_id=current_user.whatsapp_session_id
    )
    if not res.get("success"):
        raise HTTPException(status_code=400, detail=res.get("error", "Failed to generate pairing code"))
    return res

@router.post("/reset-session")
async def reset_session(current_user: User = Depends(get_current_user)):
    """Reset and clean stale session credentials for the logged-in user."""
    return await whatsapp_client.reset_session(session_id=current_user.whatsapp_session_id)

@router.post("/toggle-simulation")
async def toggle_simulation_mode(req: ToggleSimRequest, current_user: User = Depends(get_current_user)):
    """Toggle simulated demo mode for the logged-in user's session."""
    return await whatsapp_client.toggle_simulation(
        enable=req.enable,
        phone=req.phone,
        name=req.name or f"{current_user.name} (Demo)",
        session_id=current_user.whatsapp_session_id
    )
