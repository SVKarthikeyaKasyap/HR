"""Initial PostgreSQL pgvector and Row-Level Security migration."""

from alembic import op
import sqlalchemy as sa

revision = "001_initial_rls_pgvector"
down_revision = None
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("CREATE EXTENSION IF NOT EXISTS vector;")
    op.execute("CREATE EXTENSION IF NOT EXISTS pgcrypto;")

    # Enforce Row-Level Security on protected employee and audit tables
    op.execute(
        """
        DO $$
        BEGIN
            IF EXISTS (SELECT 1 FROM pg_tables WHERE tablename = 'employees') THEN
                ALTER TABLE employees ENABLE ROW LEVEL SECURITY;
                DROP POLICY IF EXISTS employees_isolation_policy ON employees;
                CREATE POLICY employees_isolation_policy ON employees
                    USING (
                        current_setting('app.current_role', true) IN ('SUPER_ADMIN', 'HR_MANAGER')
                        OR user_id::text = current_setting('app.current_user_id', true)
                    );
            END IF;
        END $$;
        """
    )


def downgrade() -> None:
    op.execute("DROP POLICY IF EXISTS employees_isolation_policy ON employees;")
