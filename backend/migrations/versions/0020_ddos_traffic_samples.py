"""Add ddos_traffic_samples table

Revision ID: 0020
Revises: 0019
"""
from alembic import op
import sqlalchemy as sa

revision = '0020'
down_revision = '0019'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        'ddos_traffic_samples',
        sa.Column('id', sa.String(36), primary_key=True),
        sa.Column('provider_id', sa.String(36), sa.ForeignKey('ddos_providers.id', ondelete='CASCADE'), nullable=False),
        sa.Column('sampled_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('bps_in', sa.Float, nullable=False, server_default='0.0'),
        sa.Column('bps_out', sa.Float, nullable=False, server_default='0.0'),
    )
    op.create_index('ix_ddos_traffic_samples_provider_id', 'ddos_traffic_samples', ['provider_id'])
    op.create_index('ix_ddos_traffic_provider_ts', 'ddos_traffic_samples', ['provider_id', 'sampled_at'])


def downgrade() -> None:
    op.drop_index('ix_ddos_traffic_provider_ts', table_name='ddos_traffic_samples')
    op.drop_index('ix_ddos_traffic_samples_provider_id', table_name='ddos_traffic_samples')
    op.drop_table('ddos_traffic_samples')
