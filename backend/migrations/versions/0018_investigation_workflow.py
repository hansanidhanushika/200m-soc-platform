"""Add investigation workflow tables and case columns

Revision ID: 0018
Revises: 0017
"""
from alembic import op
import sqlalchemy as sa

revision = '0018'
down_revision = '0017'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        'investigation_templates',
        sa.Column('id', sa.String(36), primary_key=True),
        sa.Column('name', sa.String(120), unique=True, nullable=False),
        sa.Column('description', sa.Text, server_default='', nullable=False),
        sa.Column('category', sa.String(40), nullable=False),
        sa.Column('severity_default', sa.String(10), server_default='medium', nullable=False),
        sa.Column('mitre_techniques', sa.JSON, nullable=False),
        sa.Column('phases', sa.JSON, nullable=False),
        sa.Column('auto_enrich', sa.Boolean, server_default=sa.text('true'), nullable=False),
        sa.Column('auto_correlate', sa.Boolean, server_default=sa.text('true'), nullable=False),
        sa.Column('created_by', sa.String(160), server_default='', nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('updated_at', sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index('ix_investigation_templates_category', 'investigation_templates', ['category'])

    op.create_table(
        'investigation_checklist',
        sa.Column('id', sa.String(36), primary_key=True),
        sa.Column('case_id', sa.String(36), sa.ForeignKey('cases.id', ondelete='CASCADE'), nullable=False),
        sa.Column('phase', sa.String(30), nullable=False),
        sa.Column('title', sa.String(300), nullable=False),
        sa.Column('description', sa.Text, server_default='', nullable=False),
        sa.Column('required', sa.Boolean, server_default=sa.text('true'), nullable=False),
        sa.Column('status', sa.String(20), server_default='pending', nullable=False),
        sa.Column('assignee_id', sa.String(36), sa.ForeignKey('users.id'), nullable=True),
        sa.Column('position', sa.Integer, server_default='0', nullable=False),
        sa.Column('completed_at', sa.DateTime(timezone=True), nullable=True),
        sa.Column('completed_by', sa.String(160), server_default='', nullable=False),
        sa.Column('evidence_ids', sa.JSON, nullable=False),
        sa.Column('notes', sa.Text, server_default='', nullable=False),
    )
    op.create_index('ix_investigation_checklist_case_id', 'investigation_checklist', ['case_id'])

    with op.batch_alter_table('cases') as batch_op:
        batch_op.add_column(sa.Column('is_investigation', sa.Boolean, server_default=sa.text('false'), nullable=False))
        batch_op.add_column(sa.Column('investigation_phase', sa.String(30), server_default='', nullable=False))
        batch_op.add_column(sa.Column('investigation_template_id', sa.String(36), nullable=True))
        batch_op.add_column(sa.Column('investigation_started_at', sa.DateTime(timezone=True), nullable=True))
        batch_op.add_column(sa.Column('investigation_summary', sa.Text, server_default='', nullable=False))
        batch_op.create_index('ix_cases_is_investigation', ['is_investigation'])


def downgrade() -> None:
    with op.batch_alter_table('cases') as batch_op:
        batch_op.drop_index('ix_cases_is_investigation')
        batch_op.drop_column('investigation_summary')
        batch_op.drop_column('investigation_started_at')
        batch_op.drop_column('investigation_template_id')
        batch_op.drop_column('investigation_phase')
        batch_op.drop_column('is_investigation')

    op.drop_index('ix_investigation_checklist_case_id', 'investigation_checklist')
    op.drop_table('investigation_checklist')
    op.drop_index('ix_investigation_templates_category', 'investigation_templates')
    op.drop_table('investigation_templates')
