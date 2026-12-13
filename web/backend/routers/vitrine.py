from fastapi import APIRouter, HTTPException, Query, status
from sqlalchemy import func, or_, select
from sqlalchemy.orm import joinedload

from app.models.display_inventory import DisplayInventory
from app.models.enums import StoreType, UserRole, VitrineRequestStatus
from app.models.product import Product
from app.models.store import Store
from app.models.vitrine_request import VitrineRequest
from app.services.vitrine_service import VitrineService
from web.backend.dependencies import CurrentUser, SessionDep
from web.backend.schemas.vitrine import (
    VitrineApproveAllIn,
    VitrineProductOut,
    VitrineProductPaginationOut,
    VitrineRequestCreate,
    VitrineRequestOut,
    VitrineStoreOut,
    VitrineStoreStockOut,
)

router = APIRouter(prefix="/vitrine", tags=["Vitrine"])

_VITRINE_VIEW_ROLES = {UserRole.VITRINE, UserRole.OWNER, UserRole.ADMIN}


def _ensure_vitrine_access(user) -> None:
    if user.role not in _VITRINE_VIEW_ROLES:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Недостаточно прав для доступа к разделу витрины",
        )


def _ensure_owner(user) -> None:
    if user.role != UserRole.OWNER:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Подтверждать или отклонять заявки может только руководитель",
        )


def _to_request_out(req: VitrineRequest) -> VitrineRequestOut:
    return VitrineRequestOut(
        id=req.id,
        product_id=req.product_id,
        product_sku=req.product.sku,
        product_brand=req.product.brand,
        from_store_id=req.from_store_id,
        from_store_name=req.from_store.name,
        to_store_id=req.to_store_id,
        to_store_name=req.to_store.name if req.to_store else None,
        action_type=req.action_type,
        quantity=req.quantity,
        comment=req.comment,
        status=req.status,
        created_by_user_id=req.created_by_user_id,
        created_by_name=req.created_by.name,
        reviewed_by_user_id=req.reviewed_by_user_id,
        reviewed_by_name=req.reviewed_by.name if req.reviewed_by else None,
        created_at=req.created_at,
        reviewed_at=req.reviewed_at,
    )


@router.get(
    "/stores",
    response_model=list[VitrineStoreOut],
    summary="Список магазинов для витринщика",
)
async def list_vitrine_stores(
    session: SessionDep,
    current_user: CurrentUser,
) -> list[VitrineStoreOut]:
    _ensure_vitrine_access(current_user)
    stmt = (
        select(Store)
        .where(Store.store_type == StoreType.STORE, Store.is_active.is_(True))
        .order_by(Store.id)
    )
    res = await session.execute(stmt)
    return [
        VitrineStoreOut(id=s.id, name=s.name, address=s.address)
        for s in res.scalars().all()
    ]


@router.get(
    "/brands",
    response_model=list[str],
    summary="Список брендов на витринах",
)
async def list_vitrine_brands(
    session: SessionDep,
    current_user: CurrentUser,
) -> list[str]:
    _ensure_vitrine_access(current_user)
    stmt = (
        select(Product.brand)
        .join(DisplayInventory, DisplayInventory.product_id == Product.id)
        .join(Store, Store.id == DisplayInventory.store_id)
        .where(
            Product.is_active.is_(True),
            Store.store_type == StoreType.STORE,
            Store.is_active.is_(True),
            DisplayInventory.quantity > 0,
        )
        .distinct()
        .order_by(Product.brand)
    )
    res = await session.execute(stmt)
    return [b for b in res.scalars().all() if b]


@router.get(
    "/products",
    response_model=VitrineProductPaginationOut,
    summary="Товары на витринах всех магазинов (без цен)",
)
async def list_vitrine_products(
    session: SessionDep,
    current_user: CurrentUser,
    search: str | None = Query(None),
    brand: str | None = Query(None),
    store_id: int | None = Query(None),
    page: int = Query(1, ge=1),
    page_size: int = Query(30, ge=1, le=100),
) -> VitrineProductPaginationOut:
    _ensure_vitrine_access(current_user)

    disp_filters = [
        DisplayInventory.quantity > 0,
        Store.store_type == StoreType.STORE,
        Store.is_active.is_(True),
    ]
    if store_id is not None:
        disp_filters.append(DisplayInventory.store_id == store_id)

    agg_sub = (
        select(
            DisplayInventory.product_id.label("product_id"),
            func.sum(DisplayInventory.quantity).label("total_qty"),
        )
        .join(Store, Store.id == DisplayInventory.store_id)
        .where(*disp_filters)
        .group_by(DisplayInventory.product_id)
        .subquery()
    )

    base_filters = [Product.is_active.is_(True)]
    if search and search.strip():
        q = f"%{search.strip()}%"
        base_filters.append(or_(Product.sku.ilike(q), Product.brand.ilike(q)))
    if brand and brand.strip():
        base_filters.append(Product.brand == brand.strip())

    count_stmt = (
        select(func.count())
        .select_from(Product)
        .join(agg_sub, agg_sub.c.product_id == Product.id)
        .where(*base_filters)
    )
    total = int((await session.execute(count_stmt)).scalar_one() or 0)
    total_pages = max(1, (total + page_size - 1) // page_size) if total > 0 else 0

    if total == 0:
        return VitrineProductPaginationOut(
            items=[],
            total=0,
            page=page,
            page_size=page_size,
            total_pages=0,
        )

    offset = (page - 1) * page_size
    products_stmt = (
        select(Product, agg_sub.c.total_qty)
        .join(agg_sub, agg_sub.c.product_id == Product.id)
        .where(*base_filters)
        .order_by(Product.brand, Product.sku)
        .offset(offset)
        .limit(page_size)
    )
    rows = (await session.execute(products_stmt)).all()
    product_ids = [row[0].id for row in rows]

    # Fetch per-store display quantities for this page in one query
    disp_rows_stmt = (
        select(DisplayInventory, Store.name)
        .join(Store, Store.id == DisplayInventory.store_id)
        .where(
            DisplayInventory.product_id.in_(product_ids),
            DisplayInventory.quantity > 0,
            Store.store_type == StoreType.STORE,
            Store.is_active.is_(True),
        )
        .order_by(Store.id)
    )
    if store_id is not None:
        disp_rows_stmt = disp_rows_stmt.where(DisplayInventory.store_id == store_id)
    disp_rows = (await session.execute(disp_rows_stmt)).all()

    # Fetch pending outgoing quantities per (product_id, from_store_id)
    pending_stmt = (
        select(
            VitrineRequest.product_id,
            VitrineRequest.from_store_id,
            func.coalesce(func.sum(VitrineRequest.quantity), 0),
        )
        .where(
            VitrineRequest.product_id.in_(product_ids),
            VitrineRequest.status == VitrineRequestStatus.PENDING,
        )
        .group_by(VitrineRequest.product_id, VitrineRequest.from_store_id)
    )
    pending_map: dict[tuple[int, int], int] = {}
    for p_id, s_id, p_qty in (await session.execute(pending_stmt)).all():
        pending_map[(p_id, s_id)] = int(p_qty or 0)

    stores_by_product: dict[int, list[VitrineStoreStockOut]] = {pid: [] for pid in product_ids}
    for inv, s_name in disp_rows:
        stores_by_product[inv.product_id].append(
            VitrineStoreStockOut(
                store_id=inv.store_id,
                store_name=s_name,
                quantity=inv.quantity,
                pending_outgoing=pending_map.get((inv.product_id, inv.store_id), 0),
            )
        )

    items = [
        VitrineProductOut(
            product_id=prod.id,
            sku=prod.sku,
            brand=prod.brand,
            total_display_qty=int(total_qty),
            stores=stores_by_product.get(prod.id, []),
        )
        for prod, total_qty in rows
    ]

    return VitrineProductPaginationOut(
        items=items,
        total=total,
        page=page,
        page_size=page_size,
        total_pages=total_pages,
    )


@router.get(
    "/requests/pending-count",
    summary="Количество ожидающих заявок витрины",
)
async def get_pending_count(
    session: SessionDep,
    current_user: CurrentUser,
) -> dict[str, int]:
    _ensure_vitrine_access(current_user)
    stmt = select(func.count(VitrineRequest.id)).where(
        VitrineRequest.status == VitrineRequestStatus.PENDING
    )
    count = int((await session.execute(stmt)).scalar_one() or 0)
    return {"count": count}


@router.get(
    "/requests",
    response_model=list[VitrineRequestOut],
    summary="Список заявок витрины",
)
async def list_vitrine_requests(
    session: SessionDep,
    current_user: CurrentUser,
    status_filter: VitrineRequestStatus | None = Query(None, alias="status"),
    limit: int = Query(100, ge=1, le=300),
) -> list[VitrineRequestOut]:
    _ensure_vitrine_access(current_user)

    stmt = (
        select(VitrineRequest)
        .options(
            joinedload(VitrineRequest.product),
            joinedload(VitrineRequest.from_store),
            joinedload(VitrineRequest.to_store),
            joinedload(VitrineRequest.created_by),
            joinedload(VitrineRequest.reviewed_by),
        )
        .order_by(VitrineRequest.created_at.desc(), VitrineRequest.id.desc())
        .limit(limit)
    )
    if status_filter is not None:
        stmt = stmt.where(VitrineRequest.status == status_filter)
    if current_user.role == UserRole.VITRINE:
        stmt = stmt.where(VitrineRequest.created_by_user_id == current_user.id)

    res = await session.execute(stmt)
    return [_to_request_out(r) for r in res.scalars().unique().all()]


@router.post(
    "/requests",
    response_model=VitrineRequestOut,
    status_code=status.HTTP_201_CREATED,
    summary="Создать заявку на изменение витрины (без изменения главной базы)",
)
async def create_vitrine_request(
    body: VitrineRequestCreate,
    session: SessionDep,
    current_user: CurrentUser,
) -> VitrineRequestOut:
    _ensure_vitrine_access(current_user)
    svc = VitrineService(session)
    try:
        req = await svc.create_request(
            user_id=current_user.id,
            product_id=body.product_id,
            from_store_id=body.from_store_id,
            to_store_id=body.to_store_id,
            action_type=body.action_type,
            quantity=body.quantity,
            comment=body.comment,
        )
        await session.commit()
    except ValueError as e:
        await session.rollback()
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))

    stmt = (
        select(VitrineRequest)
        .options(
            joinedload(VitrineRequest.product),
            joinedload(VitrineRequest.from_store),
            joinedload(VitrineRequest.to_store),
            joinedload(VitrineRequest.created_by),
            joinedload(VitrineRequest.reviewed_by),
        )
        .where(VitrineRequest.id == req.id)
    )
    loaded = (await session.execute(stmt)).scalar_one()
    return _to_request_out(loaded)


@router.post(
    "/requests/{request_id}/cancel",
    response_model=VitrineRequestOut,
    summary="Отменить ожидающую заявку",
)
async def cancel_vitrine_request(
    request_id: int,
    session: SessionDep,
    current_user: CurrentUser,
) -> VitrineRequestOut:
    _ensure_vitrine_access(current_user)
    svc = VitrineService(session)
    try:
        await svc.cancel_request(request_id, current_user)
        await session.commit()
    except ValueError as e:
        await session.rollback()
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))

    stmt = (
        select(VitrineRequest)
        .options(
            joinedload(VitrineRequest.product),
            joinedload(VitrineRequest.from_store),
            joinedload(VitrineRequest.to_store),
            joinedload(VitrineRequest.created_by),
            joinedload(VitrineRequest.reviewed_by),
        )
        .where(VitrineRequest.id == request_id)
    )
    loaded = (await session.execute(stmt)).scalar_one()
    return _to_request_out(loaded)


@router.post(
    "/requests/{request_id}/approve",
    response_model=VitrineRequestOut,
    summary="Одобрить заявку и применить к главной базе (Owner only)",
)
async def approve_vitrine_request(
    request_id: int,
    session: SessionDep,
    current_user: CurrentUser,
) -> VitrineRequestOut:
    _ensure_owner(current_user)
    svc = VitrineService(session)
    try:
        await svc.approve_request(request_id, current_user)
        await session.commit()
    except ValueError as e:
        await session.rollback()
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))

    stmt = (
        select(VitrineRequest)
        .options(
            joinedload(VitrineRequest.product),
            joinedload(VitrineRequest.from_store),
            joinedload(VitrineRequest.to_store),
            joinedload(VitrineRequest.created_by),
            joinedload(VitrineRequest.reviewed_by),
        )
        .where(VitrineRequest.id == request_id)
    )
    loaded = (await session.execute(stmt)).scalar_one()
    return _to_request_out(loaded)


@router.post(
    "/requests/{request_id}/reject",
    response_model=VitrineRequestOut,
    summary="Отклонить заявку витрины (Owner only)",
)
async def reject_vitrine_request(
    request_id: int,
    session: SessionDep,
    current_user: CurrentUser,
) -> VitrineRequestOut:
    _ensure_owner(current_user)
    svc = VitrineService(session)
    try:
        await svc.reject_request(request_id, current_user)
        await session.commit()
    except ValueError as e:
        await session.rollback()
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))

    stmt = (
        select(VitrineRequest)
        .options(
            joinedload(VitrineRequest.product),
            joinedload(VitrineRequest.from_store),
            joinedload(VitrineRequest.to_store),
            joinedload(VitrineRequest.created_by),
            joinedload(VitrineRequest.reviewed_by),
        )
        .where(VitrineRequest.id == request_id)
    )
    loaded = (await session.execute(stmt)).scalar_one()
    return _to_request_out(loaded)


@router.post(
    "/requests/approve-all",
    summary="Одобрить все ожидающие заявки (Owner only)",
)
async def approve_all_vitrine_requests(
    session: SessionDep,
    current_user: CurrentUser,
    body: VitrineApproveAllIn | None = None,
) -> dict[str, int]:
    _ensure_owner(current_user)
    stmt = select(VitrineRequest.id).where(
        VitrineRequest.status == VitrineRequestStatus.PENDING
    )
    if body and body.request_ids:
        stmt = stmt.where(VitrineRequest.id.in_(body.request_ids))
    stmt = stmt.order_by(VitrineRequest.id)

    ids = list((await session.execute(stmt)).scalars().all())
    if not ids:
        return {"approved_count": 0}

    svc = VitrineService(session)
    try:
        for req_id in ids:
            await svc.approve_request(req_id, current_user)
        await session.commit()
    except ValueError as e:
        await session.rollback()
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))

    return {"approved_count": len(ids)}
