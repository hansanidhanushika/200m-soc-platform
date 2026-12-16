"""Add webhook_token column to playbooks for webhook-triggered workflows."""
import sqlalchemy as sa
from alembic import op

revision = "0023"
down_revision = "0022"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("playbooks", sa.Column("webhook_token", sa.String(64), nullable=True, unique=True))


def downgrade() -> None:
    op.drop_column("playbooks", "webhook_token")
