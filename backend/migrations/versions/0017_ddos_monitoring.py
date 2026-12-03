"""Add ddos_providers and ddos_events tables

Revision ID: 0017
Revises: 0016
"""
from alembic import op
import sqlalchemy as sa

revision = '0017'
down_revision = '0016'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        'ddos_providers',
        sa.Column('id', sa.String(36), primary_key=True),
        sa.Column('name', sa.String(200), nullable=False),
        sa.Column('provider_type', sa.String(40), nullable=False),  # cloudflare|aws_shield|akamai|custom
        sa.Column('api_url', sa.String(2000), server_default='', nullable=False),
        sa.Column('config', sa.JSON, server_default='{}', nullable=False),
        sa.Column('secret_ref', sa.String(120), nullable=True),  # ref into secrets table
        sa.Column('enabled', sa.Boolean, server_default=sa.text('true'), nullable=False),
        sa.Column('status', sa.String(20), server_default='draft', nullable=False),  # draft|connected|error
        sa.Column('last_check_at', sa.DateTime(timezone=True), nullable=True),
        sa.Column('last_error', sa.String(1000), server_default='', nullable=False),
        sa.Column('client_id', sa.String(36), sa.ForeignKey('clients.id'), nullable=True, index=True),
        sa.Column('created_by', sa.String(200), server_default='', nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
        sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    )

    op.create_table(
        'ddos_events',
        sa.Column('id', sa.String(36), primary_key=True),
        sa.Column('provider_id', sa.String(36), sa.ForeignKey('ddos_providers.id', ondelete='CASCADE'), nullable=False, index=True),
        sa.Column('event_type', sa.String(40), nullable=False),  # attack_started|attack_stopped|mitigation_active|traffic_spike
        sa.Column('severity', sa.String(10), server_default='medium', nullable=False),
        sa.Column('attack_type', sa.String(60), server_default='', nullable=False),  # volumetric|protocol|application|unknown
        sa.Column('source_ips', sa.JSON, server_default='[]', nullable=False),
        sa.Column('target', sa.String(500), server_default='', nullable=False),
        sa.Column('peak_rps', sa.Integer, nullable=True),
        sa.Column('peak_bps', sa.Float, nullable=True),  # bits per second
        sa.Column('duration_seconds', sa.Integer, nullable=True),
        sa.Column('mitigated', sa.Boolean, server_default=sa.text('false'), nullable=False),
        sa.Column('details', sa.JSON, server_default='{}', nullable=False),
        sa.Column('started_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('ended_at', sa.DateTime(timezone=True), nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    )

    op.create_index('ix_ddos_events_provider_started', 'ddos_events', ['provider_id', 'started_at'])


def downgrade() -> None:
    op.drop_index('ix_ddos_events_provider_started', table_name='ddos_events')
    op.drop_table('ddos_events')
    op.drop_table('ddos_providers')
