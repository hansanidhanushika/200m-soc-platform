"""Add category column to uptime_monitors

Revision ID: 0019
Revises: 0018
"""
from alembic import op
import sqlalchemy as sa

revision = '0019'
down_revision = '0018'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column('uptime_monitors', sa.Column('category', sa.String(50), server_default='Uncategorized', nullable=False))


def downgrade() -> None:
    op.drop_column('uptime_monitors', 'category')
