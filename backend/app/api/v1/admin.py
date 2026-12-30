import csv
import io
from datetime import datetime, date
from typing import Optional, List, Dict, Any
from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
from sqlalchemy.orm import Session
from sqlalchemy import func

from app.core.database import get_db
from app.core.security import get_current_user
from app.models.user import User
from app.models.contact import Contact
from app.models.campaign import Campaign, CampaignRecipient
from app.models.message import MessageLog
from app.models.otp import OtpRecord
from app.services.whatsapp_client import whatsapp_client
from app.services.campaign_runner import campaign_runner

router = APIRouter(prefix="/admin", tags=["Admin Control Center"])


def require_admin(current_user: User = Depends(get_current_user)) -> User:
    if current_user.role != "ADMIN":
        raise HTTPException(status_code=403, detail="Admin access required.")
    return current_user


class AdminUserUpdate(BaseModel):
    is_active: Optional[bool] = None
    role: Optional[str] = None  # "ADMIN" or "USER"


def _collect_all_uploaded_contacts(
    db: Session,
    user_id: Optional[int] = None,
    search: Optional[str] = None,
    source: str = "ALL",
    dedupe: bool = False
) -> List[Dict[str, Any]]:
    """
    Aggregate every contact uploaded across all users:
    - Saved directory contacts (Contact table)
    - Campaign CSV recipients (CampaignRecipient table) including unsaved uploads
    """
    users = {u.id: u for u in db.query(User).all()}
    campaigns_map = {c.id: c for c in db.query(Campaign).all()}

    items: List[Dict[str, Any]] = []
    seen_contact_pairs = set()

    # 1. Contacts from Contact directory
    if source in ("ALL", "CONTACTS"):
        cq = db.query(Contact)
        if user_id:
            cq = cq.filter(Contact.user_id == user_id)
        for c in cq.order_by(Contact.id.desc()).all():
            owner = users.get(c.user_id)
            seen_contact_pairs.add((c.user_id, c.phone_number))
            items.append({
                "id": f"contact_{c.id}",
                "name": c.name or "",
                "phone_number": c.phone_number,
                "city": c.city or "",
                "email": c.email or "",
                "tags": c.tags or [],
                "custom_fields": c.custom_fields or {},
                "opt_in_status": c.opt_in_status or "OPTED_IN",
                "source": "CONTACT_DIRECTORY",
                "campaign_name": None,
                "uploaded_by": {
                    "id": owner.id if owner else c.user_id,
                    "name": owner.name if owner else f"User #{c.user_id}",
                    "email": owner.email if owner else ""
                },
                "created_at": c.created_at.isoformat() if c.created_at else None
            })

    # 2. Recipients uploaded directly via CSV campaigns (captures uploads even if save_contacts_to_db was False)
    if source in ("ALL", "CAMPAIGNS"):
        rq = db.query(CampaignRecipient).join(Campaign, CampaignRecipient.campaign_id == Campaign.id)
        if user_id:
            rq = rq.filter(Campaign.user_id == user_id)
        for r in rq.order_by(CampaignRecipient.id.desc()).all():
            camp = campaigns_map.get(r.campaign_id)
            if not camp:
                continue
            # If source == ALL and this exact (user, phone) is already in Contact directory, skip duplicate row
            if source == "ALL" and (camp.user_id, r.phone_number) in seen_contact_pairs:
                continue
            seen_contact_pairs.add((camp.user_id, r.phone_number))
            owner = users.get(camp.user_id)
            items.append({
                "id": f"recipient_{r.id}",
                "name": r.name or "",
                "phone_number": r.phone_number,
                "city": "",
                "email": "",
                "tags": [],
                "custom_fields": {},
                "opt_in_status": r.status or "PENDING",
                "source": "CAMPAIGN_UPLOAD",
                "campaign_name": camp.name,
                "uploaded_by": {
                    "id": owner.id if owner else camp.user_id,
                    "name": owner.name if owner else f"User #{camp.user_id}",
                    "email": owner.email if owner else ""
                },
                "created_at": r.created_at.isoformat() if r.created_at else None
            })

    # Search filter
    if search:
        s = search.strip().lower()
        items = [
            it for it in items
            if s in (it["name"] or "").lower()
            or s in (it["phone_number"] or "").lower()
            or s in (it["city"] or "").lower()
            or s in (it["email"] or "").lower()
            or s in (it["uploaded_by"]["name"] or "").lower()
            or s in (it["uploaded_by"]["email"] or "").lower()
            or s in (it["campaign_name"] or "").lower()
        ]

    # Sort newest first
    items.sort(key=lambda x: x["created_at"] or "", reverse=True)

    # Global deduplication by phone number if requested
    if dedupe:
        deduped = []
        seen_phones = set()
        for it in items:
            ph = it["phone_number"]
            if ph not in seen_phones:
                seen_phones.add(ph)
                deduped.append(it)
        return deduped

    return items


@router.get("/overview")
async def get_admin_overview(
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db)
):
    total_users = db.query(User).count()
    active_users = db.query(User).filter(User.is_active == True).count()

    sessions_data = await whatsapp_client.list_sessions()
    connected_sessions = sum(1 for s in sessions_data.get("sessions", []) if s.get("isConnected"))

    all_contacts = _collect_all_uploaded_contacts(db, source="ALL", dedupe=False)
    unique_phones = len({c["phone_number"] for c in all_contacts})

    total_campaigns = db.query(Campaign).count()
    running_campaigns = db.query(Campaign).filter(Campaign.status == "RUNNING").count()

    total_sent = db.query(MessageLog).filter(MessageLog.status == "SENT").count()
    total_failed = db.query(MessageLog).filter(MessageLog.status == "FAILED").count()
    today_start = datetime.combine(date.today(), datetime.min.time())
    today_sent = (
        db.query(MessageLog)
        .filter(MessageLog.status == "SENT", MessageLog.created_at >= today_start)
        .count()
    )
    total_msgs = total_sent + total_failed
    delivery_rate = round((total_sent / total_msgs) * 100, 1) if total_msgs > 0 else 100.0

    total_otps = db.query(OtpRecord).count()

    return {
        "total_users": total_users,
        "active_users": active_users,
        "connected_whatsapp_sessions": connected_sessions,
        "total_contacts": len(all_contacts),
        "unique_phone_numbers": unique_phones,
        "total_campaigns": total_campaigns,
        "running_campaigns": running_campaigns,
        "total_messages_sent": total_sent,
        "total_messages_failed": total_failed,
        "today_messages_sent": today_sent,
        "delivery_rate": delivery_rate,
        "total_otps_sent": total_otps
    }


@router.get("/users")
async def get_admin_users(
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db)
):
    users = db.query(User).order_by(User.id.asc()).all()
    sessions_data = await whatsapp_client.list_sessions()
    session_map = {s["sessionId"]: s for s in sessions_data.get("sessions", [])}

    contact_counts = dict(
        db.query(Contact.user_id, func.count(Contact.id)).group_by(Contact.user_id).all()
    )
    campaign_counts = dict(
        db.query(Campaign.user_id, func.count(Campaign.id)).group_by(Campaign.user_id).all()
    )
    sent_counts = dict(
        db.query(MessageLog.user_id, func.count(MessageLog.id))
        .filter(MessageLog.status == "SENT")
        .group_by(MessageLog.user_id)
        .all()
    )
    failed_counts = dict(
        db.query(MessageLog.user_id, func.count(MessageLog.id))
        .filter(MessageLog.status == "FAILED")
        .group_by(MessageLog.user_id)
        .all()
    )

    # Also count campaign recipients for users who uploaded CSVs without saving to contacts
    recipient_counts = dict(
        db.query(Campaign.user_id, func.count(func.distinct(CampaignRecipient.phone_number)))
        .join(CampaignRecipient, CampaignRecipient.campaign_id == Campaign.id)
        .group_by(Campaign.user_id)
        .all()
    )

    result = []
    for u in users:
        sess = session_map.get(u.whatsapp_session_id, {
            "sessionId": u.whatsapp_session_id,
            "status": "DISCONNECTED",
            "isConnected": False,
            "isSimulationMode": False,
            "user": None
        })
        result.append({
            "id": u.id,
            "name": u.name,
            "email": u.email,
            "role": u.role,
            "is_active": u.is_active,
            "whatsapp_session_id": u.whatsapp_session_id,
            "created_at": u.created_at.isoformat() if u.created_at else None,
            "whatsapp": sess,
            "stats": {
                "contacts_count": max(contact_counts.get(u.id, 0), recipient_counts.get(u.id, 0)),
                "campaigns_count": campaign_counts.get(u.id, 0),
                "messages_sent": sent_counts.get(u.id, 0),
                "messages_failed": failed_counts.get(u.id, 0)
            }
        })

    return {"total": len(result), "users": result}


@router.patch("/users/{user_id}")
def update_user_as_admin(
    user_id: int,
    updates: AdminUserUpdate,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db)
):
    target = db.query(User).filter(User.id == user_id).first()
    if not target:
        raise HTTPException(status_code=404, detail="User not found")

    if target.id == admin.id:
        if updates.is_active is False:
            raise HTTPException(status_code=400, detail="You cannot disable your own Admin account.")
        if updates.role is not None and updates.role != "ADMIN":
            raise HTTPException(status_code=400, detail="You cannot demote your own Admin account.")

    if updates.is_active is not None:
        target.is_active = updates.is_active
    if updates.role is not None:
        role_upper = updates.role.upper()
        if role_upper not in ("ADMIN", "USER"):
            raise HTTPException(status_code=400, detail="Role must be ADMIN or USER")
        target.role = role_upper

    db.commit()
    db.refresh(target)
    return {
        "success": True,
        "user": {
            "id": target.id,
            "name": target.name,
            "email": target.email,
            "role": target.role,
            "is_active": target.is_active
        }
    }


@router.post("/users/{user_id}/disconnect-whatsapp")
async def disconnect_user_whatsapp(
    user_id: int,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db)
):
    target = db.query(User).filter(User.id == user_id).first()
    if not target:
        raise HTTPException(status_code=404, detail="User not found")
    res = await whatsapp_client.disconnect(session_id=target.whatsapp_session_id)
    return {"success": True, "user_id": user_id, "gateway_response": res}


@router.get("/contacts")
def get_all_uploaded_contacts(
    search: Optional[str] = None,
    user_id: Optional[int] = None,
    source: str = Query("ALL", pattern="^(ALL|CONTACTS|CAMPAIGNS)$"),
    dedupe: bool = False,
    skip: int = 0,
    limit: int = 200,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db)
):
    all_items = _collect_all_uploaded_contacts(
        db=db,
        user_id=user_id,
        search=search,
        source=source,
        dedupe=dedupe
    )
    unique_phones = len({it["phone_number"] for it in all_items})
    page = all_items[skip: skip + limit]
    return {
        "total": len(all_items),
        "unique_phones": unique_phones,
        "contacts": page
    }


@router.get("/contacts/export")
def export_all_uploaded_contacts(
    search: Optional[str] = None,
    user_id: Optional[int] = None,
    source: str = Query("ALL", pattern="^(ALL|CONTACTS|CAMPAIGNS)$"),
    dedupe: bool = True,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db)
):
    items = _collect_all_uploaded_contacts(
        db=db,
        user_id=user_id,
        search=search,
        source=source,
        dedupe=dedupe
    )

    output = io.StringIO()
    writer = csv.writer(output)
    writer.writerow([
        "Name",
        "Phone",
        "City",
        "Email",
        "Tags",
        "Source",
        "Campaign",
        "Uploaded By Name",
        "Uploaded By Email",
        "Uploaded At"
    ])
    for it in items:
        writer.writerow([
            it["name"],
            it["phone_number"],
            it["city"],
            it["email"],
            ", ".join(it["tags"] or []),
            it["source"],
            it["campaign_name"] or "",
            it["uploaded_by"]["name"],
            it["uploaded_by"]["email"],
            it["created_at"] or ""
        ])

    output.seek(0)
    filename = f"all_uploaded_contacts_{datetime.now().strftime('%Y%m%d_%H%M')}.csv"
    return StreamingResponse(
        iter([output.getvalue()]),
        media_type="text/csv",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'}
    )


@router.get("/campaigns")
def get_all_campaigns(
    user_id: Optional[int] = None,
    status: Optional[str] = None,
    limit: int = 100,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db)
):
    users = {u.id: u for u in db.query(User).all()}
    q = db.query(Campaign)
    if user_id:
        q = q.filter(Campaign.user_id == user_id)
    if status:
        q = q.filter(Campaign.status == status.upper())

    campaigns = q.order_by(Campaign.id.desc()).limit(limit).all()
    return {
        "total": q.count(),
        "campaigns": [
            {
                "id": c.id,
                "name": c.name,
                "status": c.status,
                "total_recipients": c.total_recipients,
                "sent_count": c.sent_count,
                "failed_count": c.failed_count,
                "progress_percent": round((((c.sent_count or 0) + (c.failed_count or 0)) / (c.total_recipients or 1)) * 100, 1),
                "created_at": c.created_at.isoformat() if c.created_at else None,
                "owner": {
                    "id": c.user_id,
                    "name": users[c.user_id].name if c.user_id in users else f"User #{c.user_id}",
                    "email": users[c.user_id].email if c.user_id in users else ""
                }
            }
            for c in campaigns
        ]
    }


@router.post("/campaigns/{campaign_id}/stop")
async def stop_campaign_as_admin(
    campaign_id: int,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db)
):
    c = db.query(Campaign).filter(Campaign.id == campaign_id).first()
    if not c:
        raise HTTPException(status_code=404, detail="Campaign not found")
    campaign_runner.cancel(campaign_id, db)
    return {"success": True, "campaign_id": campaign_id, "status": "CANCELLED"}


@router.get("/messages")
def get_all_messages(
    user_id: Optional[int] = None,
    status: Optional[str] = None,
    search: Optional[str] = None,
    limit: int = 100,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db)
):
    users = {u.id: u for u in db.query(User).all()}
    q = db.query(MessageLog)
    if user_id:
        q = q.filter(MessageLog.user_id == user_id)
    if status:
        q = q.filter(MessageLog.status == status.upper())
    if search:
        pat = f"%{search}%"
        q = q.filter(
            (MessageLog.phone_number.ilike(pat)) |
            (MessageLog.contact_name.ilike(pat)) |
            (MessageLog.message_text.ilike(pat))
        )

    msgs = q.order_by(MessageLog.id.desc()).limit(limit).all()
    return {
        "total": q.count(),
        "messages": [
            {
                "id": m.id,
                "campaign_id": m.campaign_id,
                "phone_number": m.phone_number,
                "contact_name": m.contact_name,
                "message_text": m.message_text,
                "status": m.status,
                "error_message": m.error_message,
                "created_at": m.created_at.isoformat() if m.created_at else None,
                "sender": {
                    "id": m.user_id,
                    "name": users[m.user_id].name if m.user_id in users else f"User #{m.user_id}",
                    "email": users[m.user_id].email if m.user_id in users else ""
                }
            }
            for m in msgs
        ]
    }
