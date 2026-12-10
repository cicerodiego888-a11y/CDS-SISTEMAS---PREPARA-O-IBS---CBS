# TEF-HML-CREDITO-01 — Relatório de prontidão (crédito Destaxa)

**Data:** 2026-12-09  
**Tipo:** preparação / auditoria read-only  
**Objetivo:** deixar o roteiro de homologação física de crédito pronto, sem executar TX.

---

## Veredito

| Pergunta | Resposta |
|---|---|
| Planejamento / contrato / ambiente físico | **Prontos** |
| Execução imediata das 5 cobranças | **Bloqueada** — slot `TEF27-CREDITO` em `PRONTO_REVERSAO` (CONSUMED) até rearme autorizado; falta OK do PO |

Nenhuma TX, Host, DLL load, gate, permit ou alteração de banco foi feita nesta sprint.

---

## 1. Auditoria do fluxo

| Etapa | Situação |
|---|---|
| PDV Crédito + modal 1–12× | OK (`pdvCreditoParcelas` / TEF-CREDITO-UI-01) |
| `POST /tef/pagar` com `parcelas` | OK |
| TEF-28 `TEF27-CREDITO` + TEF-53 | OK (mapa PDV) |
| `buildCrtInput` 1× / 2–12× estabelecimento | OK (TEF-CREDITO-PROTOCOLO-01) |
| Persistência NSU / autorização / comprovantes | OK no adapter pós-`00` |
| Parcelado Administradora | Fora de escopo |

---

## 2. Parâmetros ao adapter (confirmados em código, sem DLL)

Ver `EVIDENCIA-PRECHECK.json` → `parametrosAdapterCrt`.

- **1×:** `Credito` + `A vista` + valor (sem parcela/financiado).  
- **2/3/6/12×:** `Credito` + `Parcelado` + `transacao_parcela=<n>` + `transacao_financiado=Estabelecimento` + valor.

---

## 3. Client / DLL Destaxa 1.83

| Item | Resultado |
|---|---|
| VSPagueClient | Em execução (pid 58668) — não iniciado por nós |
| `.conf` LojaACB_TACB0139 | Presente (89 165 bytes) |
| DLL x64 | 136 782 bytes · SHA manifesto **match** |
| Gate real TX | OFF (`0` / vazio) — caminho TEF-28 |

---

## 4. PinPad Gertec / COM5

| Item | Resultado |
|---|---|
| COM5 | **OK** — PPC-920/930 CDC USB-to-Serial |
| COM3 / COM4 | Unknown (fantasma) — risco de bind errado na execução |

---

## 5. Entregáveis desta sprint

| Arquivo | Conteúdo |
|---|---|
| `PRECHECK.md` | Checklist ambiente + bloqueios |
| `ROTEIRO.md` | T01–T05 (1/2/3/6/12×), valores mínimos, ficha de coleta |
| `EVIDENCIA-PRECHECK.json` | Snapshot RO (COM5, Client, DLL, slot, entradas CRT) |
| `RELATORIO.md` | Este documento |

---

## 6. Bloqueios / pré-requisitos (antes de executar)

1. **Autorização PO** para CRT crédito reais (série do roteiro).  
2. **Rearme** `TEF27-CREDITO` (hoje: venda 75 quitada, permit CONSUMED — elegível, **não** rearmado aqui).  
3. Sessão TEF-28 **ATIVA** com TTL suficiente para 5 TX.  
4. Electron/PDV com UI-01 + PROTOCOLO-01 carregados.  
5. Valores ≥ mínimos fiscais (12× → **R$ 120,00**).  
6. Confirmar COM5 no ato da TX.  
7. Validar impressão de comprovante após a 1ª aprovação (ainda **PENDENTE**).

---

## 7. Restrições cumpridas

| Restrição | Cumprida |
|---|---|
| Sem Client/NativeHost/DLL init por nós | Sim |
| Sem TX / operações financeiras | Sim |
| Sem alterar gates / permits / allowlist | Sim |
| Sem alterar banco oficial | Sim |
| Sem commit / push | Sim |

---

## Próximo passo sugerido (fora desta sprint)

Sprint de **ativação/execução** autorizada: rearmar crédito → seguir `ROTEIRO.md` T01…T05 → preencher ficha de coleta → relatório de resultados (com NSU/autorização).
