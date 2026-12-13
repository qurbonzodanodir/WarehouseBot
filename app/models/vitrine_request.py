from __future__ import annotations

from datetime import datetime
from typing import TYPE_CHECKING

from sqlalchemy import DateTime, ForeignKey, Integer, Text, func
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base
from app.models.enums import VitrineRequestAction, VitrineRequestStatus, db_enum

if TYPE_CHECKING:
    from app.models.product import Product
    from app.models.store import Store
    from app.models.user import User


class VitrineRequest(Base):
    """Заявка на изменение витрины (создаётся витринщиком, применяется только после одобрения Owner)."""

    __tablename__ = "vitrine_requests"

    id: Mapped[int] = mapped_column(primary_key=True)
    created_by_user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    reviewed_by_user_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"), nullable=True)

    product_id: Mapped[int] = mapped_column(ForeignKey("products.id"), index=True)
    from_store_id: Mapped[int] = mapped_column(ForeignKey("stores.id"), index=True)
    to_store_id: Mapped[int | None] = mapped_column(ForeignKey("stores.id"), nullable=True)

    action_type: Mapped[VitrineRequestAction] = mapped_column(
        db_enum(VitrineRequestAction, "vitrine_request_action")
    )
    quantity: Mapped[int] = mapped_column(Integer)
    comment: Mapped[str | None] = mapped_column(Text, nullable=True)
    status: Mapped[VitrineRequestStatus] = mapped_column(
        db_enum(VitrineRequestStatus, "vitrine_request_status"),
        default=VitrineRequestStatus.PENDING,
        index=True,
    )

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
    reviewed_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )

    created_by: Mapped[User] = relationship(foreign_keys=[created_by_user_id])
    reviewed_by: Mapped[User | None] = relationship(foreign_keys=[reviewed_by_user_id])
    product: Mapped[Product] = relationship()
    from_store: Mapped[Store] = relationship(foreign_keys=[from_store_id])
    to_store: Mapped[Store | None] = relationship(foreign_keys=[to_store_id])

    def __repr__(self) -> str:
        return (
            f"<VitrineRequest #{self.id} {self.action_type.value} "
            f"prod={self.product_id} qty={self.quantity} status={self.status.value}>"
        )
