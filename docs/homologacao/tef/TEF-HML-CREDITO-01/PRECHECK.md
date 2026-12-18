# TEF-HML-CREDITO-01 — Pré-check de homologação física de crédito

**Tipo:** verificação **read-only** + classificação de prontidão  
**Data:** 2026-12-09  
**Escopo alvo:** CRT crédito à vista (1×) + estabelecimento (2×, 3×, 6×, 12×)  
**Esta sprint:** **sem** Host/DLL load, **sem** TX, **sem** alteração de gates/permits/allowlist, **sem** alteração de banco, **sem** commit/push  

**Não declara** vendas aprovadas nem homologação Destaxa concluída.

---

## Legenda

| Status | Significado |
|---|---|
| **OK** | Adequado para o próximo passo autorizado |
| **PENDENTE** | Base existe; falta ação operacional autorizada |
| **BLOQUEADO** | Impede a execução física até decisão/ação |

---

## Etapa 1 — Ambiente físico / Client / DLL

| # | Item | Status | Evidência |
|---|---|---|---|
| 1 | V$Pague Client | **OK** | Processo `VSPagueClient` pid **58668**, `C:\VBI\Java\bin\VSPagueClient.exe` — **não** iniciado por esta sprint |
| 2 | Arquivo `.conf` Destaxa | **OK** | `C:\VBI\V$Pague\Client\V$PagueClient_Destaxa_LojaACB_TACB0139.conf` (89 165 bytes) — não alterado |
| 3 | Logs Client | **OK** | Pasta `C:\VBI\V$Pague\Client\logs` presente — **não** apagados |
| 4 | DLL Destaxa 1.83 x64 | **OK** | `resources\tef\destaxa\win-x64\libdll-integracao-tef.dll` size **136782**, SHA-256 = manifesto `destaxaBinarios.js` — **não** carregada |
| 5 | COM5 | **OK** | Win32 `COM5` = `PPC-920/930 CDC USB-to-Serial Port (COM5)`, Status=OK (VID_1753&PID_C902) |
| 6 | PinPad Gertec PPC-920/930 | **OK** | Identidade PnP acima. **Atenção:** COM3/COM4 Status=Unknown (fantasma) |
| 7 | Gate `DESTAXA_REAL_TRANSACTION_ENABLED` | **OK** (caminho TEF-28) | Process=`0` / User·Machine vazios → OFF |

---

## Etapa 2 — Fluxo CDS (crédito)

```
PDV Crédito → modal parcelas (1–12)
  → POST /tef/pagar { tipo: cartao_credito, valor, parcelas }
  → TEF-28 slot TEF27-CREDITO + confirmação TEF-53
  → DestaxaRealAdapter → buildCrtInput → CRT
```

| Camada | Status | Detalhe |
|---|---|---|
| UI PDV | **OK** | `pdvCreditoParcelas.js` — 1×–12×; 1×=à vista |
| Protocolo CRT | **OK** | TEF-CREDITO-PROTOCOLO-01: 1× sem parcela/financiado; 2–12× `transacao_parcela` + `financiado=Estabelecimento` |
| Adapter | **OK** | `checks.crt` expõe `input`, `parcelas`, `transacaoParcela`, `transacaoFinanciado` |
| Slot TEF-28 | **OK** | Mapa `cartao_credito` → `TEF27-CREDITO` |
| Operações reais | **OK** | Catálogo permanece `['CRT']` — **não** ampliado |
| Administradora | **N/A** | Fora de escopo (recusada no builder) |

### Parâmetros efetivos montados (sem DLL)

| Teste | `entrada` CRT (exemplo R$10,00 ilustrativo) |
|---|---|
| 1× | `…Credito;…A vista` |
| 2× | `…Parcelado;transacao_parcela=2;transacao_financiado=Estabelecimento` |
| 3× | idem `parcela=3` |
| 6× | idem `parcela=6` |
| 12× | idem `parcela=12` |

Fonte: `EVIDENCIA-PRECHECK.json` + `TEF-CREDITO-PROTOCOLO-01`.

### Coleta pós-aprovação (já persistida pelo CDS)

| Dado | Origem protocolo | Destino CDS |
|---|---|---|
| NSU | `transacao_nsu` | `tef_transacoes.nsu` |
| Autorização | `transacao_autorizacao` | `tef_transacoes.autorizacao` |
| Valor | `transacao_valor` / pedido | `tef_transacoes.valor` |
| Parcelas | pedido PDV | `tef_transacoes.parcelas` |
| Comprovantes (vias) | `transacao_comprovante_1via` / `2via` | Associação por rótulo semântico (`Via Cliente` / `Via Estabelecimento`) quando inequívoco (REPRINT-09); fallback 1via→`comprovante_cliente` / 2via→`comprovante_estabelecimento` se rótulos ausentes (ex.: cartão) |

---

## Etapa 3 — Autorização / bloqueios atuais

| Controle | Estado | Classificação |
|---|---|---|
| Sessão TEF-28 | **ATIVA** (`sessao_657875f387b807c06c0a76dc`) | **OK** |
| Slot `TEF27-CREDITO` | `PRONTO_REVERSAO` · PAGAMENTO **CONSUMED**/**CONFIRMADO** · venda **75** | **BLOQUEADO** para nova cobrança até **rearme** |
| Elegível rearme | **Sim** (código) | **PENDENTE** — **não** rearmado nesta sprint (restrição: não alterar permits) |
| NativeHost / LOAD DLL | Não iniciados por nós | **PENDENTE** na execução |
| Impressão física comprovante | Não validada nesta sprint | **PENDENTE** |
| Fingerprint KEY-03 | Vigente (ver KEY-03) | **OK** (referência) |

Nenhum permit/gate/Host foi alterado ou iniciado por esta sprint.

---

## Pré-requisitos antes da execução física

1. **PO autoriza** a série CRT crédito (1× + 2/3/6/12× estabelecimento).  
2. **Rearme** do slot `TEF27-CREDITO` (ou auto-rearme no PDV após F5/restart com patch) — sprint de ativação/execução.  
3. Confirmar sessão TEF-28 ainda **ATIVA** (ou reativar com TTL adequado para 5 TX).  
4. Electron/PDV com código PROTOCOLO-01 + UI-01 carregados.  
5. Bind PinPad em **COM5** no momento da TX (evitar COM3/4).  
6. Valores das vendas respeitando `TefFiscalValidator` (ver `ROTEIRO.md`).  
7. Cartão de crédito de teste Destaxa + senha no pinpad.

---

## Resumo executivo

| Área | Status |
|---|---|
| Client + conf + logs | **OK** |
| DLL 1.83 x64 | **OK** |
| PinPad / COM5 | **OK** (COM3/4 fantasma) |
| Contrato CRT 1× / N× estabelecimento | **OK** |
| Slot crédito livre | **BLOQUEADO** (precisa rearme) |
| TX / Host nesta sprint | **Não executados** (conforme restrição) |

**Prontidão de planejamento: SIM.**  
**Prontidão de execução imediata: NÃO** — bloqueio de slot + autorização PO + rearme.
