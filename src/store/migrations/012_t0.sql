-- PRD v0.7.34 (plan 14, T0). C-RED-1 ⓑ: a message with a tax-ID keyword followed by a number goes to no model. The mark
-- is kept on the message: a KYC replacement (C-PRV-2), a retry or a reprocessing never clears it, because the text it
-- was decided from may be gone by then. C-RED-0 / C-CLS-4: an attachment's tax-form evidence is kept the same way, so
-- the `tax_self_certification` rule label survives the replacement of the attachment.
ALTER TABLE message ADD COLUMN tax_id_model_skipped boolean NOT NULL DEFAULT false;
ALTER TABLE attachment ADD COLUMN tax_form_evidence boolean NOT NULL DEFAULT false;

CREATE FUNCTION message_tax_mark_set_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.tax_id_model_skipped AND NOT NEW.tax_id_model_skipped THEN
    RAISE EXCEPTION 'message.tax_id_model_skipped cannot be cleared (C-RED-1)';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER message_tax_mark_set_only BEFORE UPDATE OF tax_id_model_skipped ON message FOR EACH ROW EXECUTE FUNCTION message_tax_mark_set_only();

CREATE FUNCTION attachment_tax_mark_set_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.tax_form_evidence AND NOT NEW.tax_form_evidence THEN
    RAISE EXCEPTION 'attachment.tax_form_evidence cannot be cleared (C-CLS-4)';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER attachment_tax_mark_set_only BEFORE UPDATE OF tax_form_evidence ON attachment FOR EACH ROW EXECUTE FUNCTION attachment_tax_mark_set_only();

GRANT UPDATE (tax_id_model_skipped) ON message TO trunks_app;
GRANT UPDATE (tax_form_evidence) ON attachment TO trunks_app;
