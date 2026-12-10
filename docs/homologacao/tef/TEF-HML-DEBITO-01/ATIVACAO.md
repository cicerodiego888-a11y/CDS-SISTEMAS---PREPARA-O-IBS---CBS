# TEF-HML-DEBITO-01 — Ativação para 5 débitos reais

**Registrado em:** 2026-12-09T11:58:13Z  
**Sessão:** `sessao_657875f387b807c06c0a76dc` — **ATIVA**  
**Expira em:** 2026-12-09T19:58:13Z (TTL ~8h)  
**Gate global:** OFF (`DESTAXA_REAL_TRANSACTION_ENABLED=0`)  
**DLL / CRT nesta etapa:** não chamados  
**Venda nesta etapa:** não executada  

Evidência: `EVIDENCIA-TEF28-ATIVADO.json`

---

## Estado do slot débito

| Campo | Valor |
|---|---|
| Slot | `TEF27-DEBITO` |
| Estado | `AGUARDANDO_VINCULO` |
| Permit PAGAMENTO | `permit_857129be7f2c2625ac53bc0c` — **ISSUED** |
| vendaId | null |

Slots crédito/PIX também ISSUED (não usar neste roteiro).

---

## O que você faz agora (5 vendas)

1. **Feche** o modal “Pagamento TEF não iniciado” e a venda travada de R$ 5,59.  
2. Abra **venda nova** no PDV (BALCÃO).  
3. Finalize com **Cartão de débito** à vista — valor positivo (valores diferentes entre as 5).  
4. Quando aparecer a liberação TEF-53, confirme **Sim**.  
5. Siga no pinpad (COM5 / PPC-920/930) até aprovação.  
6. Após quitação, o PDV **rearma sozinho** (`PDV_REARME_AUTO_POS_QUITACAO`).  
7. Repita os passos 2–6 até completar **5** vendas.

Se aparecer `SLOT_QUITADO_REARMAR` ou slot preso após quitação:

```powershell
$env:DESTAXA_REAL_TRANSACTION_ENABLED='0'
node "docs/homologacao/tef/TEF-HML-DEBITO-01/rearmar-debito-se-preciso.js"
```

Se a sessão expirar de novo:

```powershell
$env:DESTAXA_REAL_TRANSACTION_ENABLED='0'
node "docs/homologacao/tef/TEF-HML-DEBITO-01/ativar-tef28-cinco-debitos.js"
```

---

## Ambiente (recheck)

| Item | Status |
|---|---|
| Fingerprint `abfd6c4be7598aa8` | OK (KEY-03) |
| V$Pague Client | Em execução (pid 58444) |
| DLL Destaxa 1.83 x64 | Presente |
| Gate global | OFF |
| TEF-28 | ATIVA — débito pronto |

---

## Não declarar

Esta ativação **não** aprova vendas nem conclui homologação Destaxa. As 5 aprovações financeiras ficam a cargo do operador no PDV/pinpad.
