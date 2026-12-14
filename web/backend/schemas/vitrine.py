from datetime import datetime
from pydantic import BaseModel, Field

from app.models.enums import VitrineRequestAction, VitrineRequestStatus


class VitrineStoreStockOut(BaseModel):
    store_id: int
    store_name: str
    quantity: int
    pending_outgoing: int = 0


class VitrineProductOut(BaseModel):
    product_id: int
    sku: str
    brand: str
    photo_url: str | None = None
    total_display_qty: int
    stores: list[VitrineStoreStockOut]


class VitrineProductPaginationOut(BaseModel):
    items: list[VitrineProductOut]
    total: int
    page: int
    page_size: int
    total_pages: int


class VitrineStoreOut(BaseModel):
    id: int
    name: str
    address: str | None = None


class VitrineRequestCreate(BaseModel):
    product_id: int
    from_store_id: int
    to_store_id: int | None = None
    action_type: VitrineRequestAction
    quantity: int = Field(gt=0, le=10000)
    comment: str | None = Field(default=None, max_length=500)


class VitrineRequestOut(BaseModel):
    id: int
    product_id: int
    product_sku: str
    product_brand: str
    from_store_id: int
    from_store_name: str
    to_store_id: int | None = None
    to_store_name: str | None = None
    action_type: VitrineRequestAction
    quantity: int
    comment: str | None = None
    status: VitrineRequestStatus
    created_by_user_id: int
    created_by_name: str
    reviewed_by_user_id: int | None = None
    reviewed_by_name: str | None = None
    created_at: datetime
    reviewed_at: datetime | None = None


class VitrineApproveAllIn(BaseModel):
    request_ids: list[int] | None = None
