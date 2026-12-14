from decimal import Decimal
from pydantic import BaseModel, Field


class ProductOut(BaseModel):
    id: int
    sku: str
    brand: str
    price: Decimal
    store_price: Decimal | None = None
    is_active: bool
    photo_url: str | None = None

    model_config = {"from_attributes": True}


class ProductCreate(BaseModel):
    sku: str = Field(..., min_length=1, max_length=100)
    brand: str = Field(..., min_length=1, max_length=120)
    price: Decimal = Field(..., gt=0)
    store_price: Decimal | None = Field(None, gt=0)


class ProductUpdate(BaseModel):
    sku: str | None = Field(None, min_length=1, max_length=100)
    brand: str | None = Field(None, min_length=1, max_length=120)
    price: Decimal | None = Field(None, gt=0)
    store_price: Decimal | None = Field(None, gt=0)
    is_active: bool | None = None


class ProductInventoryOut(BaseModel):
    store_id: int
    store_name: str
    quantity: int
    is_display: bool = False


class ProductPaginationOut(BaseModel):
    items: list[ProductOut]
    total: int
    page: int
    page_size: int
    total_pages: int


class ProductPickerOut(BaseModel):
    id: int
    sku: str
    brand: str
    price: Decimal
    store_price: Decimal | None = None

    model_config = {"from_attributes": True}


class BrandStatOut(BaseModel):
    id: int
    name: str
    product_count: int
