"""Identify measured DDoS traffic series separately from legacy samples."""
import sqlalchemy as sa
from alembic import op

revision = "0022"
down_revision = "0021"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("ddos_traffic_samples", sa.Column("series", sa.String(64), nullable=False, server_default="legacy"))
    op.execute("UPDATE ddos_providers SET status = 'draft', last_check_at = NULL, last_error = ''")


def downgrade() -> None:
    op.drop_column("ddos_traffic_samples", "series")
