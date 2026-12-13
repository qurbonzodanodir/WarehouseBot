from decimal import Decimal

import pytest
import pytest_asyncio
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

import app.models  # noqa: F401 - register all models
from app.core.database import Base
from app.models.display_inventory import DisplayInventory
from app.models.enums import (
    StockMovementType,
    StoreType,
    UserRole,
    VitrineRequestAction,
    VitrineRequestStatus,
)
from app.models.inventory import Inventory
from app.models.product import Product
from app.models.stock_movement import StockMovement
from app.models.store import Store
from app.models.user import User
from app.services.vitrine_service import VitrineService


@pytest_asyncio.fixture
async def session():
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)

    async_session = async_sessionmaker(engine, expire_on_commit=False, class_=AsyncSession)
    async with async_session() as s:
        yield s

    await engine.dispose()


async def _seed_data(session: AsyncSession):
    wh = Store(name="Главный склад", store_type=StoreType.WAREHOUSE)
    s1 = Store(name="Магазин 1", store_type=StoreType.STORE)
    s2 = Store(name="Магазин 2", store_type=StoreType.STORE)
    session.add_all([wh, s1, s2])
    await session.flush()

    vitrine_user = User(name="Витринщик", email="vitrine@test.local", role=UserRole.VITRINE)
    owner = User(name="Шеф", email="owner@test.local", role=UserRole.OWNER)
    session.add_all([vitrine_user, owner])
    await session.flush()

    prod = Product(sku="681205", brand="Elysium", price=Decimal("109.00"), store_price=Decimal("110.00"))
    session.add(prod)
    await session.flush()

    disp1 = DisplayInventory(store_id=s1.id, product_id=prod.id, quantity=5)
    wh_inv = Inventory(store_id=wh.id, product_id=prod.id, quantity=20)
    session.add_all([disp1, wh_inv])
    await session.commit()

    return wh, s1, s2, vitrine_user, owner, prod


@pytest.mark.asyncio
async def test_vitrine_transfer_requires_owner_approval(session: AsyncSession):
    wh, s1, s2, vitrine_user, owner, prod = await _seed_data(session)
    svc = VitrineService(session)

    # Create pending transfer request
    req = await svc.create_request(
        user_id=vitrine_user.id,
        product_id=prod.id,
        from_store_id=s1.id,
        to_store_id=s2.id,
        action_type=VitrineRequestAction.TRANSFER,
        quantity=3,
    )
    await session.commit()
    assert req.status == VitrineRequestStatus.PENDING

    # Main DB must NOT be modified yet
    disp1 = (await session.execute(select(DisplayInventory).where(DisplayInventory.store_id == s1.id))).scalar_one()
    disp2 = (await session.execute(select(DisplayInventory).where(DisplayInventory.store_id == s2.id))).scalar_one_or_none()
    assert disp1.quantity == 5
    assert disp2 is None

    # Cannot over-allocate including pending requests
    with pytest.raises(ValueError):
        await svc.create_request(
            user_id=vitrine_user.id,
            product_id=prod.id,
            from_store_id=s1.id,
            to_store_id=s2.id,
            action_type=VitrineRequestAction.TRANSFER,
            quantity=3,  # only 2 left unreserved
        )

    # Owner approves
    approved = await svc.approve_request(req.id, owner)
    await session.commit()
    assert approved.status == VitrineRequestStatus.APPROVED

    disp1_after = (await session.execute(select(DisplayInventory).where(DisplayInventory.store_id == s1.id))).scalar_one()
    disp2_after = (await session.execute(select(DisplayInventory).where(DisplayInventory.store_id == s2.id))).scalar_one()
    assert disp1_after.quantity == 2
    assert disp2_after.quantity == 3


@pytest.mark.asyncio
async def test_vitrine_to_warehouse_and_remove_and_reject(session: AsyncSession):
    wh, s1, s2, vitrine_user, owner, prod = await _seed_data(session)
    svc = VitrineService(session)

    req_wh = await svc.create_request(
        user_id=vitrine_user.id,
        product_id=prod.id,
        from_store_id=s1.id,
        action_type=VitrineRequestAction.TO_WAREHOUSE,
        quantity=2,
    )
    req_rem = await svc.create_request(
        user_id=vitrine_user.id,
        product_id=prod.id,
        from_store_id=s1.id,
        action_type=VitrineRequestAction.REMOVE,
        quantity=1,
    )
    req_rej = await svc.create_request(
        user_id=vitrine_user.id,
        product_id=prod.id,
        from_store_id=s1.id,
        action_type=VitrineRequestAction.REMOVE,
        quantity=2,
    )
    await session.commit()

    await svc.approve_request(req_wh.id, owner)
    await svc.approve_request(req_rem.id, owner)
    await svc.reject_request(req_rej.id, owner)
    await session.commit()

    disp1 = (await session.execute(select(DisplayInventory).where(DisplayInventory.store_id == s1.id))).scalar_one()
    wh_inv = (await session.execute(select(Inventory).where(Inventory.store_id == wh.id))).scalar_one()
    assert disp1.quantity == 2  # 5 - 2 (to wh) - 1 (remove) = 2 (rejected 2 untouched)
    assert wh_inv.quantity == 22  # 20 + 2

    movements = (await session.execute(select(StockMovement))).scalars().all()
    types = {m.movement_type for m in movements}
    assert StockMovementType.DISPLAY_RETURN in types
    assert StockMovementType.DISPLAY_REMOVE in types
