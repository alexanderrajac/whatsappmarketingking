import httpx
import logging
from app.core.config import settings
from typing import Optional, Dict, Any

logger = logging.getLogger(__name__)

class WhatsAppClient:
    def __init__(self):
        self.gateway_url = settings.WHATSAPP_GATEWAY_URL.rstrip('/')

    def _session_url(self, session_id: str, path: str) -> str:
        sid = session_id or "user_1"
        return f"{self.gateway_url}/sessions/{sid}/{path.lstrip('/')}"

    async def list_sessions(self) -> Dict[str, Any]:
        """List all active WhatsApp sessions on the gateway."""
        try:
            async with httpx.AsyncClient(timeout=10.0) as client:
                res = await client.get(f"{self.gateway_url}/sessions")
                if res.status_code == 200:
                    return res.json()
                return {"count": 0, "sessions": []}
        except Exception as e:
            logger.error(f"Error listing WhatsApp sessions: {e}")
            return {"count": 0, "sessions": []}

    async def get_status(self, session_id: str = "user_1") -> Dict[str, Any]:
        """Fetch WhatsApp connection status, QR code, and user profile for a specific user session."""
        try:
            async with httpx.AsyncClient(timeout=10.0) as client:
                res = await client.get(self._session_url(session_id, "status"))
                if res.status_code == 200:
                    return res.json()
                return {
                    "sessionId": session_id,
                    "status": "DISCONNECTED",
                    "isConnected": False,
                    "error": f"Gateway returned status {res.status_code}",
                    "qrCode": None
                }
        except Exception as e:
            logger.error(f"Error checking WhatsApp status for {session_id}: {e}")
            return {
                "sessionId": session_id,
                "status": "UNREACHABLE",
                "isConnected": False,
                "error": f"Cannot connect to WhatsApp Gateway at {self.gateway_url}",
                "qrCode": None
            }

    async def send_message(
        self,
        phone: str,
        message: str,
        media_url: Optional[str] = None,
        media_type: Optional[str] = None,
        session_id: str = "user_1"
    ) -> Dict[str, Any]:
        """Send a WhatsApp message through the user's linked device session."""
        try:
            payload = {
                "phone": phone,
                "message": message,
                "mediaUrl": media_url,
                "mediaType": media_type
            }
            async with httpx.AsyncClient(timeout=30.0) as client:
                res = await client.post(self._session_url(session_id, "send-message"), json=payload)
                data = res.json()
                if res.status_code == 200 and data.get("success"):
                    return {
                        "success": True,
                        "message_id": data.get("messageId"),
                        "status": "SENT",
                        "to": phone,
                        "simulated": data.get("simulated", False)
                    }
                else:
                    return {
                        "success": False,
                        "error": data.get("error", "Failed to send message"),
                        "status": "FAILED"
                    }
        except Exception as e:
            logger.error(f"Error sending WhatsApp message to {phone} (session={session_id}): {e}")
            return {
                "success": False,
                "error": str(e),
                "status": "FAILED"
            }

    async def disconnect(self, session_id: str = "user_1") -> Dict[str, Any]:
        """Log out the user's WhatsApp session."""
        try:
            async with httpx.AsyncClient(timeout=10.0) as client:
                res = await client.post(self._session_url(session_id, "logout"))
                return res.json()
        except Exception as e:
            return {"success": False, "error": str(e)}

    async def request_pairing_code(self, phone: str, session_id: str = "user_1") -> Dict[str, Any]:
        """Request 8-character pairing code for linking the user's phone number."""
        try:
            async with httpx.AsyncClient(timeout=15.0) as client:
                res = await client.post(self._session_url(session_id, "pair-code"), json={"phone": phone})
                data = res.json()
                if res.status_code == 200 and data.get("success"):
                    return data
                return {
                    "success": False,
                    "error": data.get("error", "Failed to generate pairing code")
                }
        except Exception as e:
            logger.error(f"Error requesting pairing code for {phone} (session={session_id}): {e}")
            return {"success": False, "error": str(e)}

    async def reset_session(self, session_id: str = "user_1") -> Dict[str, Any]:
        """Reset and clean stale session credentials for this user."""
        try:
            async with httpx.AsyncClient(timeout=10.0) as client:
                res = await client.post(self._session_url(session_id, "reset-session"))
                return res.json()
        except Exception as e:
            return {"success": False, "error": str(e)}

    async def toggle_simulation(
        self,
        enable: Optional[bool] = None,
        phone: Optional[str] = None,
        name: Optional[str] = None,
        session_id: str = "user_1"
    ) -> Dict[str, Any]:
        """Toggle simulation/demo mode for this user's session."""
        try:
            async with httpx.AsyncClient(timeout=10.0) as client:
                res = await client.post(self._session_url(session_id, "toggle-simulation"), json={
                    "enable": enable,
                    "phone": phone,
                    "name": name
                })
                return res.json()
        except Exception as e:
            return {"success": False, "error": str(e)}

whatsapp_client = WhatsAppClient()
