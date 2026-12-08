# KEY-RECOVERY-04 — Criação de chave TEF nova (SSD antigo destruído)

**Data:** 2026-12-07  
**Autorização PO:** `CRIAR NOVA`  
**Resultado:** **OK**  
**Fingerprint nova:** `abfd6c4be7598aa8`  
**Fingerprint histórica (`1c6d56245ac4e501`):** substituída (irrecuperável após SSD)

---

## 1. Ações

| Etapa | Resultado |
| --- | --- |
| Backup stores órfãos em `docs/.../KEY-RECOVERY-04/backups/` | OK |
| Quarentena em `ProgramData\...\ _quarentena-tef-chave\` | OK (`ceb5fe40…`, `875ecf8a…`) |
| Geração no `safeStorage` do `User` / `cds-sistemas-erp` | OK |
| Gravação em `dados\.tef-signing-key.v1` | OK — SHA `f7565c7f…` |
| Gravação em `dados-bc stire novo\.tef-signing-key.v1` | OK — mesmo SHA |
| Decrypt imediato + fingerprint | OK |
| Segredo exportado em relatório | **Não** |
| Native Host / permits / cobrança | **Não** |

Evidência: `EVIDENCIA-CHAVE-NOVA.json`.

---

## 2. Efeitos

- `npm start` deve passar do provisionamento TEF neste PC.
- Identidade TEF **nova** — evidências assinadas com a chave antiga **não** validam.
- Destaxa Host `VALIDATED` / permits / PDV real: validar em sprint própria.

---

## 3. Próximo passo do usuário

```powershell
npm start
```

Se ainda falhar, enviar o trecho do terminal após o boot.
