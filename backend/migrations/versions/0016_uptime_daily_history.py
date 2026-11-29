"""Store daily uptime history independently of detailed check retention.

Revision ID: 0016
Revises: 0015
"""
import sqlalchemy as sa
from alembic import op

revision = "0016"
down_revision = "0015"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "uptime_days",
        sa.Column("monitor_id", sa.String(36), sa.ForeignKey("uptime_monitors.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("day", sa.Date, primary_key=True, index=True),
        sa.Column("checks", sa.Integer, nullable=False),
        sa.Column("down", sa.Integer, nullable=False),
        sa.Column("degraded", sa.Integer, nullable=False),
        sa.Column("response_total_ms", sa.Integer, nullable=False),
        sa.Column("response_samples", sa.Integer, nullable=False),
        sa.Column("first_failure_at", sa.DateTime(timezone=True)),
        sa.Column("last_failure_at", sa.DateTime(timezone=True)),
    )
    op.execute(sa.text("""
        INSERT INTO uptime_days
            (monitor_id, day, checks, down, degraded, response_total_ms, response_samples, first_failure_at, last_failure_at)
        SELECT monitor_id, (checked_at AT TIME ZONE 'UTC')::date, count(*),
               count(*) FILTER (WHERE status = 'down'), count(*) FILTER (WHERE status = 'degraded'),
               coalesce(sum(response_time_ms), 0), count(response_time_ms),
               min(checked_at) FILTER (WHERE status = 'down'), max(checked_at) FILTER (WHERE status = 'down')
        FROM uptime_checks
        GROUP BY monitor_id, (checked_at AT TIME ZONE 'UTC')::date
    """))


def downgrade() -> None:
    op.drop_table("uptime_days")
