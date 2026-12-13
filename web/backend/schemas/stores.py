from decimal import Decimal
from pydantic import BaseModel, Field
from app.models.enums import StoreType
from typing import Optional, List


class StoreOut(BaseModel):
    id: int
    name: str
    address: str
    store_type: StoreType
    current_debt: Decimal
    is_active: bool

    model_config = {"from_attributes": True}


class StoreCatalogCard(BaseModel):
    id: int
    name: str
    address: str
    total_items: int
    total_value: Decimal
    display_value: Decimal = Decimal(0)


class StoreCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=255)
    address: str = Field("", max_length=500)
    store_type: StoreType = StoreType.STORE


class InventoryItemOut(BaseModel):
    product_id: int
    product_sku: str
    product_brand: str = ""
    quantity: int
    is_display: bool = False
    product_price: Decimal = Decimal(0)


class EmployeeCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=255)
    role: str = Field(..., description="seller | warehouse")

class StoreUpdate(BaseModel):
    name: Optional[str] = Field(None, min_length=1, max_length=255)
    address: Optional[str] = Field(None, max_length=500)

class EmployeeUpdate(BaseModel):
    name: Optional[str] = Field(None, min_length=1, max_length=255)
    role: Optional[str] = Field(None, description="seller | warehouse")

class ReceiveStockInput(BaseModel):
    product_id: int
    quantity: int = Field(..., gt=0, description="Quantity to receive")


class SetQuantityInput(BaseModel):
    product_id: int
    quantity: int = Field(..., ge=0, description="Quantity to set")



class BulkReceiveItem(BaseModel):
    sku: str = Field(..., min_length=1, max_length=255)
    quantity: int = Field(..., gt=0)
    price: Optional[Decimal] = Field(None, description="New price of the product if applicable")
    brand: Optional[str] = Field(None, description="Brand/firm for this specific item")


class BulkReceiveInput(BaseModel):
    items: list[BulkReceiveItem]
    default_brand: Optional[str] = None
    replace_quantity: bool = Field(False, description="If True, replaces existing quantity instead of adding")


class DispatchDisplayInput(BaseModel):
    product_id: int
    target_store_ids: list[int]
    quantity: int = Field(..., gt=0)


class BulkVitrinaItem(BaseModel):
    sku: str = Field(..., min_length=1)
    brand: str = Field(..., min_length=1)
    price: Optional[Decimal] = None
    store_price: Optional[Decimal] = None


class BulkVitrinaInput(BaseModel):
    store_id: int
    items: list[BulkVitrinaItem]


class PaginatedInventoryResponse(BaseModel):
    items: List[InventoryItemOut]
    total: int
    page: int
    page_size: int
    total_pages: int
    total_value: Decimal = Decimal(0)
    display_value: Decimal = Decimal(0)


class VitrineUserCreate(BaseModel):
    name: str
    email: str
    password: str
