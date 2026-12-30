import logging
import os
import shutil
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import inspect

from app.core.config import settings
from app.core.database import Base, engine
from app.models import (
    User,
    Contact,
    ContactTag,
    Template,
    Campaign,
    CampaignRecipient,
    MessageLog,
    AppSetting,
    OtpRecord,
    ApiKey
)
from app.api.v1 import (
    auth,
    admin,
    contacts,
    templates,
    campaigns,
    messages,
    analytics,
    settings as settings_api,
    whatsapp,
    otp
)

logging.basicConfig(level=logging.INFO, format="%(asctime)s - %(name)s - %(levelname)s - %(message)s")
logger = logging.getLogger(__name__)

def ensure_multi_tenant_schema():
    """
    If an older single-tenant SQLite database exists (without `users` table or `contacts.user_id`),
    safely back it up and recreate tables with proper per-user composite unique constraints.
    """
    inspector = inspect(engine)
    existing_tables = inspector.get_table_names()

    needs_rebuild = False
    if "contacts" in existing_tables:
        contact_cols = [c["name"] for c in inspector.get_columns("contacts")]
        if "user_id" not in contact_cols:
            needs_rebuild = True

    if needs_rebuild and "sqlite" in settings.DATABASE_URL:
        db_path = settings.DATABASE_URL.replace("sqlite:///", "")
        if os.path.exists(db_path):
            backup_path = f"{db_path}.single_user.bak"
            if not os.path.exists(backup_path):
                shutil.copy2(db_path, backup_path)
            logger.warning(f"Upgrading legacy single-user DB ({db_path}) -> multi-user schema (backup: {backup_path})")
        Base.metadata.drop_all(bind=engine)

    Base.metadata.create_all(bind=engine)

ensure_multi_tenant_schema()

app = FastAPI(
    title=settings.PROJECT_NAME,
    openapi_url=f"{settings.API_V1_STR}/openapi.json",
    docs_url="/docs"
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.BACKEND_CORS_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Mount API Routers
app.include_router(auth.router, prefix=settings.API_V1_STR)
app.include_router(admin.router, prefix=settings.API_V1_STR)
app.include_router(whatsapp.router, prefix=settings.API_V1_STR)
app.include_router(contacts.router, prefix=settings.API_V1_STR)
app.include_router(templates.router, prefix=settings.API_V1_STR)
app.include_router(campaigns.router, prefix=settings.API_V1_STR)
app.include_router(messages.router, prefix=settings.API_V1_STR)
app.include_router(analytics.router, prefix=settings.API_V1_STR)
app.include_router(settings_api.router, prefix=settings.API_V1_STR)
app.include_router(otp.router, prefix=settings.API_V1_STR)

@app.get("/")
def root():
    return {
        "app": settings.PROJECT_NAME,
        "mode": "multi-user",
        "status": "online",
        "docs": "/docs",
        "api_v1": settings.API_V1_STR
    }

@app.get("/health")
def health():
    return {"status": "healthy"}
