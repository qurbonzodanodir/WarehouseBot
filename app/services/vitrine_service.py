from datetime import datetime, timezone

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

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
from app.models.vitrine_request import VitrineRequest
from app.services import catalog_cache


class VitrineService:
    """Бизнес-логика заявок на изменение витрины и их подтверждения."""

    def __init__(self, session: AsyncSession):
        self.session = session

    async def _get_main_warehouse_id(self) -> int | None:
        stmt = (
            select(Store.id)
            .where(Store.store_type == StoreType.WAREHOUSE, Store.is_active.is_(True))
            .order_by(Store.id)
            .limit(1)
        )
        res = await self.session.execute(stmt)
        return res.scalar_one_or_none()

    async def create_request(
        self,
        *,
        user_id: int,
        product_id: int,
        from_store_id: int,
        action_type: VitrineRequestAction,
        quantity: int,
        to_store_id: int | None = None,
        comment: str | None = None,
    ) -> VitrineRequest:
        if quantity <= 0:
            raise ValueError("Количество должно быть больше нуля")

        product = await self.session.get(Product, product_id)
        if not product or not product.is_active:
            raise ValueError("Товар не найден или неактивен")

        from_store = await self.session.get(Store, from_store_id)
        if not from_store or not from_store.is_active or from_store.store_type != StoreType.STORE:
            raise ValueError("Исходный магазин не найден")

        resolved_to_store_id: int | None = None
        if action_type == VitrineRequestAction.TRANSFER:
            if to_store_id is None:
                raise ValueError("Укажите магазин назначения для переноса")
            if to_store_id == from_store_id:
                raise ValueError("Нельзя перенести товар на витрину того же магазина")
            to_store = await self.session.get(Store, to_store_id)
            if not to_store or not to_store.is_active or to_store.store_type != StoreType.STORE:
                raise ValueError("Магазин назначения не найден")
            resolved_to_store_id = to_store_id
        elif action_type == VitrineRequestAction.TO_WAREHOUSE:
            warehouse_id = await self._get_main_warehouse_id()
            if warehouse_id is None:
                raise ValueError("Главный склад не найден")
            resolved_to_store_id = warehouse_id
        elif action_type == VitrineRequestAction.REMOVE:
            resolved_to_store_id = None

        disp_stmt = select(DisplayInventory.quantity).where(
            DisplayInventory.store_id == from_store_id,
            DisplayInventory.product_id == product_id,
        )
        disp_res = await self.session.execute(disp_stmt)
        current_qty = disp_res.scalar_one_or_none() or 0

        pending_stmt = select(func.coalesce(func.sum(VitrineRequest.quantity), 0)).where(
            VitrineRequest.from_store_id == from_store_id,
            VitrineRequest.product_id == product_id,
            VitrineRequest.status == VitrineRequestStatus.PENDING,
        )
        pending_res = await self.session.execute(pending_stmt)
        pending_qty = int(pending_res.scalar_one() or 0)

        available_qty = current_qty - pending_qty
        if available_qty < quantity:
            raise ValueError(
                f"На витрине «{from_store.name}» доступно {max(0, available_qty)} шт. "
                f"(всего {current_qty}, в ожидании {pending_qty})"
            )

        req = VitrineRequest(
            created_by_user_id=user_id,
            product_id=product_id,
            from_store_id=from_store_id,
            to_store_id=resolved_to_store_id,
            action_type=action_type,
            quantity=quantity,
            comment=comment.strip() if comment and comment.strip() else None,
            status=VitrineRequestStatus.PENDING,
        )
        self.session.add(req)
        await self.session.flush()
        return req

    async def cancel_request(self, request_id: int, actor: User) -> VitrineRequest:
        req = await self.session.get(VitrineRequest, request_id)
        if not req:
            raise ValueError("Заявка не найдена")
        if req.status != VitrineRequestStatus.PENDING:
            raise ValueError("Можно отменить только ожидающую заявку")
        if req.created_by_user_id != actor.id and actor.role != UserRole.OWNER:
            raise ValueError("Вы можете отменить только свою заявку")

        req.status = VitrineRequestStatus.CANCELLED
        req.reviewed_by_user_id = actor.id
        req.reviewed_at = datetime.now(timezone.utc)
        await self.session.flush()
        return req

    async def reject_request(self, request_id: int, reviewer: User) -> VitrineRequest:
        req = await self.session.get(VitrineRequest, request_id)
        if not req:
            raise ValueError("Заявка не найдена")
        if req.status != VitrineRequestStatus.PENDING:
            raise ValueError("Заявка уже обработана")

        req.status = VitrineRequestStatus.REJECTED
        req.reviewed_by_user_id = reviewer.id
        req.reviewed_at = datetime.now(timezone.utc)
        await self.session.flush()
        return req

    async def approve_request(self, request_id: int, reviewer: User) -> VitrineRequest:
        stmt = (
            select(VitrineRequest)
            .where(VitrineRequest.id == request_id)
            .with_for_update()
        )
        res = await self.session.execute(stmt)
        req = res.scalar_one_or_none()
        if not req:
            raise ValueError("Заявка не найдена")
        if req.status != VitrineRequestStatus.PENDING:
            raise ValueError(f"Заявка #{request_id} уже обработана")

        from_disp_stmt = (
            select(DisplayInventory)
            .where(
                DisplayInventory.store_id == req.from_store_id,
                DisplayInventory.product_id == req.product_id,
            )
            .with_for_update()
        )
        from_disp_res = await self.session.execute(from_disp_stmt)
        from_disp = from_disp_res.scalar_one_or_none()
        if not from_disp or from_disp.quantity < req.quantity:
            actual = from_disp.quantity if from_disp else 0
            raise ValueError(
                f"Недостаточно товара на витрине по заявке #{req.id}: "
                f"есть {actual} шт., нужно {req.quantity} шт."
            )

        from_disp.quantity -= req.quantity

        if req.action_type == VitrineRequestAction.TRANSFER:
            if req.to_store_id is None:
                raise ValueError("В заявке на перенос не указан магазин назначения")
            to_disp_stmt = (
                select(DisplayInventory)
                .where(
                    DisplayInventory.store_id == req.to_store_id,
                    DisplayInventory.product_id == req.product_id,
                )
                .with_for_update()
            )
            to_disp_res = await self.session.execute(to_disp_stmt)
            to_disp = to_disp_res.scalar_one_or_none()
            if to_disp is None:
                to_disp = DisplayInventory(
                    store_id=req.to_store_id,
                    product_id=req.product_id,
                    quantity=0,
                )
                self.session.add(to_disp)
            to_disp.quantity += req.quantity

            self.session.add(
                StockMovement(
                    product_id=req.product_id,
                    from_store_id=req.from_store_id,
                    to_store_id=req.to_store_id,
                    quantity=req.quantity,
                    movement_type=StockMovementType.DISPLAY_TRANSFER,
                    user_id=req.created_by_user_id,
                )
            )
            catalog_cache.invalidate_store(req.to_store_id)

        elif req.action_type == VitrineRequestAction.TO_WAREHOUSE:
            warehouse_id = req.to_store_id or await self._get_main_warehouse_id()
            if warehouse_id is None:
                raise ValueError("Главный склад не найден")
            wh_inv_stmt = (
                select(Inventory)
                .where(
                    Inventory.store_id == warehouse_id,
                    Inventory.product_id == req.product_id,
                )
                .with_for_update()
            )
            wh_inv_res = await self.session.execute(wh_inv_stmt)
            wh_inv = wh_inv_res.scalar_one_or_none()
            if wh_inv is None:
                wh_inv = Inventory(
                    store_id=warehouse_id,
                    product_id=req.product_id,
                    quantity=0,
                )
                self.session.add(wh_inv)
            wh_inv.quantity += req.quantity

            self.session.add(
                StockMovement(
                    product_id=req.product_id,
                    from_store_id=req.from_store_id,
                    to_store_id=warehouse_id,
                    quantity=req.quantity,
                    movement_type=StockMovementType.DISPLAY_RETURN,
                    user_id=req.created_by_user_id,
                )
            )
            catalog_cache.invalidate_store(warehouse_id)

        elif req.action_type == VitrineRequestAction.REMOVE:
            self.session.add(
                StockMovement(
                    product_id=req.product_id,
                    from_store_id=req.from_store_id,
                    to_store_id=None,
                    quantity=req.quantity,
                    movement_type=StockMovementType.DISPLAY_REMOVE,
                    user_id=req.created_by_user_id,
                )
            )

        req.status = VitrineRequestStatus.APPROVED
        req.reviewed_by_user_id = reviewer.id
        req.reviewed_at = datetime.now(timezone.utc)

        catalog_cache.invalidate_store(req.from_store_id)
        await self.session.flush()
        return req
