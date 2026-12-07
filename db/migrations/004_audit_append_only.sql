-- Audit records can be added but not changed or removed through normal SQL (threat T7 in the security document).
-- A privileged database administrator could still drop these triggers, so production also needs a restricted
-- database role per service (residual risk RR3/RR4).
CREATE OR REPLACE FUNCTION audit.block_changes() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS audit_log_no_update_delete ON audit.audit_log;
CREATE TRIGGER audit_log_no_update_delete BEFORE UPDATE OR DELETE ON audit.audit_log
  FOR EACH ROW EXECUTE FUNCTION audit.block_changes();

DROP TRIGGER IF EXISTS audit_log_no_truncate ON audit.audit_log;
CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON audit.audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION audit.block_changes();
