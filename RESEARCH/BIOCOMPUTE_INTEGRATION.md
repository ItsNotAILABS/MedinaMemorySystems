# Medina Memory ↔ CHIMERIA BioCompute research integration

Canonical executable SDK: https://github.com/ItsNotAILABS/Chimeria/tree/research/artificial-life-v0/research/biocompute

Proposed archival artifact fields: tenant_id, record_id, codec_version, bytes_sha256, dna_alphabet_encoding, provenance, sensitivity, retention_policy. DNA-alphabet encoding is reversible binary mapping, not physical DNA archival storage, encryption or error correction. Store and enforce policy in existing memory infrastructure. This is an integration contract; no production database migrations were performed.
