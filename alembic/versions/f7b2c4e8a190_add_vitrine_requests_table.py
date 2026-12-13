"""Add vitrine_requests table

Revision ID: f7b2c4e8a190
Revises: e4a1c9d7b230
Create Date: 2026-12-13
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "f7b2c4e8a190"
down_revision: Union[str, Sequence[str], None] = "e4a1c9d7b230"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "vitrine_requests",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("created_by_user_id", sa.Integer(), nullable=False),
        sa.Column("reviewed_by_user_id", sa.Integer(), nullable=True),
        sa.Column("product_id", sa.Integer(), nullable=False),
        sa.Column("from_store_id", sa.Integer(), nullable=False),
        sa.Column("to_store_id", sa.Integer(), nullable=True),
        sa.Column(
            "action_type",
            sa.Enum(
                "transfer",
                "to_warehouse",
                "remove",
                name="vitrine_request_action",
                native_enum=False,
            ),
            nullable=False,
        ),
        sa.Column("quantity", sa.Integer(), nullable=False),
        sa.Column("comment", sa.Text(), nullable=True),
        sa.Column(
            "status",
            sa.Enum(
                "pending",
                "approved",
                "rejected",
                "cancelled",
                name="vitrine_request_status",
                native_enum=False,
            ),
            nullable=False,
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("reviewed_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(["created_by_user_id"], ["users.id"]),
        sa.ForeignKeyConstraint(["reviewed_by_user_id"], ["users.id"]),
        sa.ForeignKeyConstraint(["product_id"], ["products.id"]),
        sa.ForeignKeyConstraint(["from_store_id"], ["stores.id"]),
        sa.ForeignKeyConstraint(["to_store_id"], ["stores.id"]),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_vitrine_requests_created_by_user_id", "vitrine_requests", ["created_by_user_id"])
    op.create_index("ix_vitrine_requests_product_id", "vitrine_requests", ["product_id"])
    op.create_index("ix_vitrine_requests_from_store_id", "vitrine_requests", ["from_store_id"])
    op.create_index("ix_vitrine_requests_status", "vitrine_requests", ["status"])


def downgrade() -> None:
    op.drop_index("ix_vitrine_requests_status", table_name="vitrine_requests")
    op.drop_index("ix_vitrine_requests_from_store_id", table_name="vitrine_requests")
    op.drop_index("ix_vitrine_requests_product_id", table_name="vitrine_requests")
    op.drop_index("ix_vitrine_requests_created_by_user_id", table_name="vitrine_requests")
    op.drop_table("vitrine_requests")
