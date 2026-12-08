# DESTAXA-REAL-DEBITO-01 — Correção NFC-e venda #12

**Data:** 2026-12-08T00:06:46Z

---

## Causa

`fiscal_certificado_senha` estava **vazia** no `mercadao.db` → `PKCS#12 MAC could not be verified`.

TEF da venda #12 não foi alterado (já estava aprovado).

---

## Correção

1. Senha do PFX restaurada (backup que abre o certificado oficial).
2. NFC-e reemitida (número `1000001` reutilizado da tentativa pendente).
3. UI/API: salvar config fiscal **não apaga** mais a senha quando o campo vem vazio.

---

## Resultado

| Item | Valor |
| --- | --- |
| Status | **autorizada** |
| Número | 1000001 / série 1 |
| Chave | `23261247627408000151650010010000011053609371` |
| Protocolo | `223261108057784` |

Evidência: `EVIDENCIA-NFCE-12-EMITIDA.json`
