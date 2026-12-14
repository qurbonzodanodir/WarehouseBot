"""Add photo_url to products

Revision ID: a9c3e5f1b204
Revises: f7b2c4e8a190
Create Date: 2026-12-14
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "a9c3e5f1b204"
down_revision: Union[str, Sequence[str], None] = "f7b2c4e8a190"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("products", sa.Column("photo_url", sa.String(length=255), nullable=True))


def downgrade() -> None:
    op.drop_column("products", "photo_url")
