from app.models.enums import StoreType
from app.services.product_service import ProductService
from decimal import Decimal
from fastapi import APIRouter, HTTPException, Query, File, UploadFile, Form, Depends
import csv
import io
from sqlalchemy import select, delete
from sqlalchemy.orm import joinedload

from app.models.display_inventory import DisplayInventory
from app.models.inventory import Inventory
from app.models.enums import UserRole
from app.models.store import Store
from web.backend.dependencies import CurrentUser, SessionDep
from web.backend.schemas.stores import InventoryItemOut, ReceiveStockInput, SetQuantityInput, BulkReceiveInput, DispatchDisplayInput, BulkVitrinaInput, PaginatedInventoryResponse
from app.bot.bot import bot
from app.services.notification_service import NotificationService
from aiogram.types import InlineKeyboardMarkup, InlineKeyboardButton
import logging
logger = logging.getLogger(__name__)

router = APIRouter(prefix="/inventory", tags=["Inventory"])


def normalize_import_brand(brand: str) -> str:
    value = brand.strip()
    if len(value) > 1 and value[0].lower() == "o" and value[1:].isdigit():
        return f"0{value[1:]}"
    return value


def sku_import_candidates(sku: str) -> list[str]:
    value = sku.strip().upper()
    candidates = [value]
    if value.isdigit() and not value.startswith("0"):
        candidates.append(f"0{value}")
    return candidates


@router.get(
    "/{store_id:int}",
    response_model=PaginatedInventoryResponse,
    summary="Остатки магазина / склада",
    description="Возвращает товары с количеством для указанного магазина (включая витрину).",
)
async def get_store_inventory(
    store_id: int,
    session: SessionDep,
    current_user: CurrentUser,
    include_empty: bool = Query(False),
    search: str | None = Query(None),
    brand: str | None = Query(None),
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=1, le=100),
) -> PaginatedInventoryResponse:
    if current_user.role == UserRole.VITRINE:
        raise HTTPException(status_code=403, detail="Access denied")
    if current_user.role == UserRole.SELLER and current_user.store_id != store_id:
        raise HTTPException(status_code=403, detail="Access denied")

    # 1. Fetch regular inventory
    stmt_reg = (
        select(Inventory)
        .options(joinedload(Inventory.product))
        .where(Inventory.store_id == store_id)
    )
    if not include_empty:
        stmt_reg = stmt_reg.where(Inventory.quantity > 0)
    
    res_reg = await session.execute(stmt_reg)
    items_reg = res_reg.scalars().all()

    # 2. Fetch display inventory
    stmt_disp = (
        select(DisplayInventory)
        .options(joinedload(DisplayInventory.product))
        .where(DisplayInventory.store_id == store_id)
    )
    if not include_empty:
        stmt_disp = stmt_disp.where(DisplayInventory.quantity > 0)
    
    res_disp = await session.execute(stmt_disp)
    items_disp = res_disp.scalars().all()

    # Combine and merge by product_id
    merged = {}
    for inv in items_reg:
        product_id = inv.product_id
        if product_id in merged:
            merged[product_id].quantity += inv.quantity
        else:
            merged[product_id] = InventoryItemOut(
                product_id=inv.product_id,
                product_sku=inv.product.sku,
                product_brand=inv.product.brand or "",
                quantity=inv.quantity,
                is_display=False,
                product_price=inv.product.price or Decimal(0)
            )
    
    for inv in items_disp:
        product_id = inv.product_id
        if product_id in merged:
            merged[product_id].quantity += inv.quantity
            merged[product_id].is_display = True
        else:
            merged[product_id] = InventoryItemOut(
                product_id=inv.product_id,
                product_sku=inv.product.sku,
                product_brand=inv.product.brand or "",
                quantity=inv.quantity,
                is_display=True,
                product_price=inv.product.price or Decimal(0)
            )

    # Convert to list and sort by SKU
    items_list = list(merged.values())
    items_list.sort(key=lambda x: x.product_sku)

    search_q = (search or "").strip().lower()
    brand_norm = (brand or "").strip().lower().replace(" ", "").replace("-", "")

    def _matches(sku: str, brand_name: str) -> bool:
        if search_q and search_q not in sku.lower() and search_q not in brand_name.lower():
            return False
        if brand_norm:
            bn = brand_name.strip().lower().replace(" ", "").replace("-", "")
            if bn != brand_norm:
                return False
        return True

    # Apply search/brand filter to merged list (for table)
    if search_q or brand_norm:
        items_list = [
            it for it in items_list
            if _matches(it.product_sku, it.product_brand)
        ]

    # Regular vs display value calculated separately (before merge)
    total_value = Decimal(0)
    for inv in items_reg:
        sku = inv.product.sku if inv.product else ""
        brand_name = (inv.product.brand or "") if inv.product else ""
        if not _matches(sku, brand_name):
            continue
        price = inv.product.price if inv.product and inv.product.price is not None else Decimal(0)
        total_value += Decimal(str(inv.quantity)) * price

    display_value = Decimal(0)
    for inv in items_disp:
        sku = inv.product.sku if inv.product else ""
        brand_name = (inv.product.brand or "") if inv.product else ""
        if not _matches(sku, brand_name):
            continue
        price = inv.product.price if inv.product and inv.product.price is not None else Decimal(0)
        display_value += Decimal(str(inv.quantity)) * price

    # Apply pagination
    total = len(items_list)
    total_pages = (total + page_size - 1) // page_size
    offset = (page - 1) * page_size
    paginated_items = items_list[offset:offset + page_size]

    return PaginatedInventoryResponse(
        items=paginated_items,
        total=total,
        page=page,
        page_size=page_size,
        total_pages=total_pages,
        total_value=total_value,
        display_value=display_value,
    )


@router.get(
    "",
    response_model=dict,
    summary="Остатки всех магазинов",
    description="Возвращает остатки сгруппированные по магазинам (только Owner/Warehouse, включая витрину).",
)
async def get_all_inventory(
    session: SessionDep,
    current_user: CurrentUser,
) -> dict:
    if current_user.role not in (UserRole.OWNER, UserRole.WAREHOUSE):
        raise HTTPException(status_code=403, detail="Access denied")

    stores_result = await session.execute(select(Store).where(Store.is_active.is_(True)))
    stores = stores_result.scalars().all()
    store_map = {store.id: store.name for store in stores}
    result = {store.id: {"store_name": store.name, "items": []} for store in stores}

    # Regular inventory for all stores in one query.
    reg_result = await session.execute(
        select(Inventory)
        .options(joinedload(Inventory.product))
        .where(Inventory.quantity > 0, Inventory.store_id.in_(store_map.keys()))
    )
    for inv in reg_result.scalars().all():
        result[inv.store_id]["items"].append(
            {
                "product_id": inv.product_id,
                "sku": inv.product.sku,
                "quantity": inv.quantity,
                "is_display": False,
            }
        )

    # Display inventory for all stores in one query.
    disp_result = await session.execute(
        select(DisplayInventory)
        .options(joinedload(DisplayInventory.product))
        .where(DisplayInventory.quantity > 0, DisplayInventory.store_id.in_(store_map.keys()))
    )
    for inv in disp_result.scalars().all():
        result[inv.store_id]["items"].append(
            {
                "product_id": inv.product_id,
                "sku": inv.product.sku,
                "quantity": inv.quantity,
                "is_display": True,
            }
        )

    return result

@router.post(
    "/receive",
    response_model=dict,
    summary="Приход товара на Главный Склад",
    description="Добавляет количество существующего товара на Главный Склад (только Owner/Warehouse).",
)
async def receive_inventory(
    body: ReceiveStockInput,
    session: SessionDep,
    current_user: CurrentUser,
) -> dict:
    if current_user.role not in (UserRole.OWNER, UserRole.WAREHOUSE):
        raise HTTPException(status_code=403, detail="Access denied")

    from app.services.store_service import StoreService
    store_svc = StoreService(session)
    warehouse_id = await store_svc.get_main_warehouse_id()
    if not warehouse_id:
        raise HTTPException(status_code=404, detail="Главный склад не найден")

    from app.services.transaction_service import TransactionService
    txn_svc = TransactionService(session)
    
    try:
        inv = await txn_svc.receive_stock(
            warehouse_store_id=warehouse_id,
            product_id=body.product_id,
            quantity=body.quantity,
            user_id=current_user.id,
        )
        await session.commit()
    except ValueError as e:
        await session.rollback()
        raise HTTPException(status_code=400, detail=str(e))
    except Exception:
        await session.rollback()
        raise HTTPException(status_code=500, detail="Internal server error")
        
    return {
        "success": True, 
        "product_id": inv.product_id, 
        "new_quantity": inv.quantity
    }


@router.patch(
    "/set-quantity",
    response_model=dict,
    summary="Установить количество товара на Главном Складе",
    description="Напрямую устанавливает (заменяет) количество товара на Главном Складе.",
)
async def set_warehouse_quantity(
    body: SetQuantityInput,
    session: SessionDep,
    current_user: CurrentUser,
) -> dict:
    if current_user.role not in (UserRole.OWNER, UserRole.WAREHOUSE):
        raise HTTPException(status_code=403, detail="Access denied")

    from app.services.store_service import StoreService
    store_svc = StoreService(session)
    warehouse_id = await store_svc.get_main_warehouse_id()
    if not warehouse_id:
        raise HTTPException(status_code=404, detail="Главный склад не найден")

    try:
        inv_stmt = select(Inventory).where(
            Inventory.store_id == warehouse_id,
            Inventory.product_id == body.product_id,
        )
        inv_res = await session.execute(inv_stmt)
        existing_inv = inv_res.scalar_one_or_none()

        if existing_inv:
            existing_inv.quantity = body.quantity
        else:
            session.add(Inventory(
                store_id=warehouse_id,
                product_id=body.product_id,
                quantity=body.quantity,
            ))
        await session.commit()
    except Exception:
        await session.rollback()
        raise HTTPException(status_code=500, detail="Internal server error")

    return {
        "success": True,
        "product_id": body.product_id,
        "new_quantity": body.quantity,
    }

@router.post(
    "/bulk-receive",
    response_model=dict,
    summary="Массовый приход товара из Excel",
    description="Принимает список SKU и количеств, обновляет остатки на Главном Складе (Создаёт новые товары если их нет).",
)
async def bulk_receive_inventory(
    body: BulkReceiveInput,
    session: SessionDep,
    current_user: CurrentUser,
) -> dict:
    if current_user.role not in (UserRole.OWNER, UserRole.WAREHOUSE):
        raise HTTPException(status_code=403, detail="Access denied")

    from app.services.store_service import StoreService
    from app.services.product_service import ProductService
    from app.services.transaction_service import TransactionService
    from app.models.product import Product
    
    store_svc = StoreService(session)
    product_svc = ProductService(session)
    txn_svc = TransactionService(session)
    
    warehouse_id = await store_svc.get_main_warehouse_id()
    if not warehouse_id:
        raise HTTPException(status_code=404, detail="Главный склад не найден")

    updated_count = 0
    created_count = 0
    
    try:
        for item in body.items:
            sku = item.sku.strip().upper()
            if not sku:
                raise HTTPException(status_code=400, detail="SKU cannot be empty")
            if item.quantity <= 0:
                raise HTTPException(status_code=400, detail=f"Invalid quantity for SKU {sku}")

            # Resolve effective brand: per-item brand is required
            effective_brand: str | None = (
                item.brand.strip() if item.brand and item.brand.strip()
                else (body.default_brand.strip() if body.default_brand else None)
            )
            if effective_brand:
                effective_brand = normalize_import_brand(effective_brand)
            if not effective_brand:
                raise HTTPException(
                    status_code=400,
                    detail=f"Фирма обязательна для товара SKU='{sku}'. Выберите фирму для каждого товара."
                )

            # Find product by SKU and brand. If Excel dropped a leading zero, reuse the
            # existing zero-prefixed product instead of creating a duplicate.
            stmt = select(Product).where(
                Product.sku.in_(sku_import_candidates(sku)),
                Product.brand == effective_brand
            )
            res = await session.execute(stmt)
            candidates = res.scalars().all()
            product = next((p for p in candidates if p.sku == sku), None) or next(
                (p for p in candidates if p.sku == f"0{sku}"),
                None,
            )

            if not product:
                # Create new product
                price_val = Decimal(str(item.price)) if item.price is not None else Decimal(0)
                if price_val < 0:
                    raise HTTPException(status_code=400, detail=f"Invalid price for SKU {sku}")
                product = await product_svc.create_product(
                    sku=sku,
                    price=price_val,
                    brand=effective_brand,
                )
                created_count += 1
            else:
                # Update existing product — apply price if provided
                if item.price is not None:
                    new_price = Decimal(str(item.price))
                    if new_price < 0:
                        raise HTTPException(status_code=400, detail=f"Invalid price for SKU {sku}")
                    product.price = new_price
                
            # Receive stock — replace or accumulate based on flag
            inv_stmt = select(Inventory).where(
                Inventory.store_id == warehouse_id,
                Inventory.product_id == product.id,
            )
            inv_res = await session.execute(inv_stmt)
            existing_inv = inv_res.scalar_one_or_none()

            if existing_inv:
                if body.replace_quantity:
                    existing_inv.quantity = item.quantity
                else:
                    existing_inv.quantity += item.quantity
            else:
                session.add(Inventory(
                    store_id=warehouse_id,
                    product_id=product.id,
                    quantity=item.quantity,
                ))
            updated_count += 1
            
        await session.commit()
    except HTTPException:
        await session.rollback()
        raise
    except Exception as e:
        await session.rollback()
        logger.exception("bulk_receive_inventory error: %s", str(e))
        raise HTTPException(status_code=500, detail=f"Ошибка базы данных: {str(e)}")
    
    return {
        "success": True,
        "processed": updated_count,
        "created": created_count,
    }


@router.post(
    "/dispatch-display",
    response_model=dict,
    summary="Отправить образцы (витрину) в магазин",
    description="Перемещает товар с Главного Склада в статус 'Образец' для магазинов.",
)
async def dispatch_display(
    body: DispatchDisplayInput,
    session: SessionDep,
    current_user: CurrentUser,
) -> dict:
    if current_user.role not in (UserRole.OWNER, UserRole.WAREHOUSE):
        raise HTTPException(status_code=403, detail="Access denied")

    from app.services.store_service import StoreService
    store_svc = StoreService(session)
    warehouse_id = await store_svc.get_main_warehouse_id()
    if not warehouse_id:
        raise HTTPException(status_code=404, detail="Главный склад не найден")

    from app.services.transaction_service import TransactionService
    txn_svc = TransactionService(session)
    
    dispatched_orders = []
    
    try:
        from app.models.user import User
        from app.models.product import Product
        
        # Verify the product exists first
        product_res = await session.execute(
            select(Product).where(Product.id == body.product_id)
        )
        product = product_res.scalar_one_or_none()
        if not product:
            raise HTTPException(status_code=404, detail="Товар не найден")

        for store_id in body.target_store_ids:
            display_order, _ = await txn_svc.dispatch_display_items_direct(
                warehouse_store_id=warehouse_id,
                target_store_id=store_id,
                product_id=body.product_id,
                quantity=body.quantity,
                user_id=current_user.id,
            )
            
            # Flush so order IDs are populated for notifications
            await session.flush()
            dispatched_orders.append((display_order, False))
            
        await session.commit()
    except ValueError as e:
        await session.rollback()
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        await session.rollback()
        raise HTTPException(status_code=500, detail=f"Internal server error: {str(e)}")
    
    # Send Telegram notifications for orders that require it
    for display_order, requires_seller_confirmation in dispatched_orders:
        if requires_seller_confirmation:
            try:
                notif_svc = NotificationService(bot, session)
                await notif_svc.notify_sellers(
                    store_id=display_order.store_id,
                    text=lambda t: t("display_dispatched_seller_notif", sku=product.sku, qty=display_order.quantity),
                    reply_markup=lambda t: InlineKeyboardMarkup(inline_keyboard=[
                        [
                            InlineKeyboardButton(
                                text=t("btn_received"),
                                callback_data=f"display:receive:{display_order.id}"
                            ),
                            InlineKeyboardButton(
                                text=t("btn_not_received"),
                                callback_data=f"display:reject:{display_order.id}"
                            )
                        ]
                    ])
                )
            except Exception as exc:
                logger.error("Failed to send web dispatch notification: %s", exc)
        
    return {
        "success": True,
        "dispatched_count": len(dispatched_orders),
    }


@router.post(
    "/import-vitrina",
    response_model=dict,
    summary="Массовая загрузка товаров на витрину",
    description="Принимает JSON со списком товаров и добавляет их в выбранный магазин (по 1 шт).",
)
async def import_vitrina_endpoint(
    body: BulkVitrinaInput,
    session: SessionDep,
    current_user: CurrentUser,
) -> dict:
    if current_user.role not in (UserRole.OWNER, UserRole.WAREHOUSE):
        raise HTTPException(status_code=403, detail="Access denied")

    from app.models.product import Product
    from app.services.store_service import StoreService
    
    store_svc = StoreService(session)
    
    store = await session.get(Store, body.store_id)
    if not store:
        raise HTTPException(status_code=404, detail="Указанный магазин/склад не найден")

    products_to_add = 0
    products_updated = 0
    qty_added = 0

    try:
        skus: set[str] = {
            candidate
            for item in body.items
            for candidate in sku_import_candidates(item.sku)
        }
        products_result = await session.execute(select(Product).where(Product.sku.in_(skus)))
        # Create a map of (sku, brand) -> Product to correctly handle duplicates
        products_map: dict[tuple[str, str], Product] = {
            (product.sku, product.brand): product for product in products_result.scalars().all()
        }

        for item in body.items:
            sku = item.sku
            brand = normalize_import_brand(item.brand)
            product = next(
                (products_map.get((candidate, brand)) for candidate in sku_import_candidates(sku) if (candidate, brand) in products_map),
                None,
            )
            if not product:
                product = Product(
                    sku=sku,
                    brand=brand,
                    price=item.price if item.price is not None else Decimal("0.00"),
                    store_price=item.store_price,
                    is_active=True,
                )
                session.add(product)
                products_map[(sku, brand)] = product
                products_to_add += 1
            else:
                products_map[(product.sku, brand)] = product
                product.is_active = True
                if item.price is not None:
                    product.price = item.price
                if "store_price" in item.model_fields_set:
                    product.store_price = item.store_price
                products_updated += 1

        await session.flush()

        inventory_model = DisplayInventory if store.store_type == StoreType.STORE else Inventory
        product_ids = list({product.id for product in products_map.values() if product.id is not None})
        
        inventory_map: dict[int, DisplayInventory | Inventory] = {}
        if product_ids:
            inventory_result = await session.execute(
                select(inventory_model).where(
                    inventory_model.store_id == store.id,
                    inventory_model.product_id.in_(product_ids),
                )
            )
            inventory_map = {
                inventory.product_id: inventory
                for inventory in inventory_result.scalars().all()
            }

        for item in body.items:
            brand = normalize_import_brand(item.brand)
            
            # Find which SKU candidate was actually used/saved in the map
            matched_candidate = next((c for c in sku_import_candidates(item.sku) if (c, brand) in products_map), item.sku)
            product = products_map[(matched_candidate, brand)]
            
            inventory = inventory_map.get(product.id)

            if not inventory:
                inventory = inventory_model(
                    store_id=store.id,
                    product_id=product.id,
                    quantity=1,
                )
                session.add(inventory)
                inventory_map[product.id] = inventory
            else:
                inventory.quantity += 1
            qty_added += 1

        await session.commit()
    except Exception as e:
        await session.rollback()
        raise HTTPException(status_code=500, detail=f"Ошибка базы данных: {str(e)}")

    return {
        "success": True,
        "store": store.name,
        "created": products_to_add,
        "updated": products_updated,
        "added_qty": qty_added
    }
