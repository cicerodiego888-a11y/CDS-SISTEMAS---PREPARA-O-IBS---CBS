# DESTAXA-PIX-06 — Preparar primeiro PIX real no PDV

**Data:** 2026-12-08  
**Autorização PO:** 1× PIX real R$ 1,00 **manual no PDV**  
**Cursor:** preparação apenas — **sem** `TX_START`, QR, consumo de permit ou cobrança

---

## Resultado

| Campo | Valor |
| --- | --- |
| Sessão / permit | **OK** — ativos e intactos |
| Componentes | V$Pague **UP**, DLL presente, PinPad COM5 **OK**, PDV Electron **UP** |
| Cobrança pelo Cursor | **Não iniciada** |
| PDV preparado | **Sim** (app aberto, gate OFF) |
| Bloqueio operacional | **Sim — atenção** (venda 14 × fluxo PDV de venda nova) |

O PO pode operar no PDV agora; ver §5 antes de pagar.

---

## 1. Identificação (revalidada RO)

| Campo | Valor | Check |
| --- | --- | --- |
| Sessão | `sessao_b46236e883e3e212924b6bbe` | ATIVA |
| TTL | até `2026-12-08T20:53:50.525Z` | válido |
| Permit | `permit_54becc9ca690ac3c9888d19c` | **ISSUED** |
| Slot | `TEF27-PIX` / `PRONTO_PAGAMENTO` | OK |
| Operação / valor | `PIX` / 100 centavos | OK |
| Venda | **14** | vínculo exclusivo |
| `consumidoEm` | **null** | OK (inalterado desde PIX-05) |

Gate: `DESTAXA_REAL_TRANSACTION_ENABLED` **OFF** (processo `0`, User vazio).  
Allowlist: somente **`CRT`**.

---

## 2. Componentes

| Componente | Estado |
| --- | --- |
| V$PagueClient | **UP** PID **18848** · `:60603` / `:60906` |
| `.conf` | `C:\VBI\V$Pague\Client\V$PagueClient_Destaxa_LojaACB_TACB0139.conf` |
| DLL 1.83 (x64) | Presente em `resources\tef\destaxa\win-x64\libdll-integracao-tef.dll` (**não** carregada nesta sprint) |
| PinPad | DB `porta_com=COM5` PPC930; PnP COM5 **OK** |
| NativeHost | **Não** iniciado (sobe no 1º `prepararAutorizacao` sob o PDV) |
| PDV Electron | **UP** PID **19172** (`npm start`, gate env `0`) |

Nenhuma transação financeira / DLL TX foi disparada pelo Cursor.

---

## 3. Fluxo PDV × slot/permit

- `pix_tef` → slot fixo `TEF27-PIX` (`pdvTef28Homologacao.js`).
- Pagamento R$ 1,00 com sessão TEF-28 ativa usa `confirmacao_manual_operador` + `slot_id`.
- Slot já está **`PRONTO_PAGAMENTO`** com venda **14** e permit **ISSUED**.

---

## 4. Confirmações obrigatórias

| Item | Confirmação |
| --- | --- |
| Cobrança iniciada pelo Cursor | **Não** |
| `TX_START` / QR / consumo permit | **Não** |
| Gate global ligado | **Não** |
| Allowlist ampliada | **Não** |
| Débito / crédito / CRT alterados | **Não** |
| PDV preparado para ação manual do PO | **Sim** (Electron aberto) |

---

## 5. Bloqueio operacional (importante para o PO)

O fluxo padrão do PDV **persiste uma venda nova** antes do TEF. O slot PIX, porém, já está vinculado à **venda 14**.

Se o PO criar outra venda (ex.: #15) e pagar `pix_tef` R$ 1,00, o preparo TEF-28 tende a responder **`TEF28_VENDA_DIVERGENTE`** (slot ≠ venda corrente).

Não foi localizada, nesta preparação, UI de “retomar venda #14” no PDV.  
**Não** foi feito re-vínculo/desvínculo (proibido nesta sprint).

**Como proceder (PO):**

1. Preferir concluir o pagamento **sobre a venda #14** (R$ 1,00 / `pix_tef`), se houver caminho operacional para isso.  
2. Nos diálogos TEF-53: liberar homologação **Sim** + confirmação manual.  
3. Manter gate **OFF**; não ligar `DESTAXA_REAL_TRANSACTION_ENABLED`.  
4. Se a UI só permitir venda nova → **parar** e autorizar sprint de re-vínculo (sem cobrança automática).

---

## 6. Artefatos

- `RELATORIO.md` (este)  
- `EVIDENCIA-PRECHECK.json`  
- `EVIDENCIA-RUNTIME.json`  
- `precheck-ro.js` (leitura; sem TX)

**Estado final:** PDV preparado e aguardando a ação manual do PO; Cursor **não** iniciou cobrança.
