# DESTAXA-REAL-DEBITO-01 — Primeiro teste real no PDV

**Data:** 2026-12-07  
**Autorização PO:** 1× débito CRT R$ 1,00  
**Resultado:** **NÃO EXECUTADO** — pré-condições obrigatórias incompletas  
**Gate real:** **permanece OFF** (`DESTAXA_REAL_TRANSACTION_ENABLED` ausente)  
**Cobrança / débito / crédito / PIX / estorno:** **Nenhuma**

Evidência RO: `EVIDENCIA-PRECHECK-RO.json`

---

## 1. Matriz de pré-condições

| # | Condição | Status | Evidência |
| --- | --- | --- | --- |
| 1 | Banco oficial correto (`dados`) | **OK** | `C:\ProgramData\MercantilFiscal\dados\mercadao.db` existe; store `.tef-signing-key.v1` SHA `f7565c7f…` = KEY-RECOVERY-04 |
| 2 | NativeHost validado + DLL carregada | **NÃO COMPROVADO** | Processo Electron/CDS PDV **ausente**; sem sessão Host para STATUS/LOAD/INIT |
| 3 | PinPad operacional + terminal | **NÃO COMPROVADO** | Depende do Host/ERP em execução |
| 4 | CRT permitida na allowlist | **OK (código)** | `OPERACOES_REAIS_PERMITIDAS = ['CRT']` — sem ampliar allowlist |
| 5 | Sem outra TEF ativa/pendente | **OK (DB RO)** | `pendentes: []`; TEF #1 = `nao_realizada` |
| 6 | Ambiente Destaxa apto | **PARCIAL** | `VSPagueClient.exe` UP (`app-partner.destaxa.cloud:60410`); CDS/Host não acoplados |
| 7 | Sem bloqueio de segurança/identidade | **NÃO COMPROVADO em runtime** | DB sem pendentes; bootstrap Host não revalidado nesta sessão |
| 8 | Valor PDV = R$ 1,00 | **NÃO APLICÁVEL** | PDV não aberto — valor não pôde ser confirmado na UI |

---

## 2. Impedimentos concretos (gate NÃO aberto)

1. **CDS PDV / Electron não está em execução** — impossível “iniciar pelo fluxo normal do CDS PDV”.
2. **NativeHost / DLL / PinPad / terminal** não puderam ser confirmados sem o ERP.
3. Por regra da sprint: *se alguma condição falhar, NÃO executar a transação*.

Nenhuma variável de gate foi alterada. Nenhuma venda, permit, lease, CRT, FINALIZE ou estorno foi disparada.

---

## 3. Estado observado (somente leitura)

| Item | Valor |
| --- | --- |
| `DB_DIR` User/Machine/process | vazio (default oficial `dados`) |
| Gate env | `null` / OFF |
| Store TEF | fingerprint sprint `abfd6c4be7598aa8` (store SHA `f7565c7f…`) |
| Pendências TEF | **0** |
| TEF #1 | `nao_realizada`, payload `NULL` |
| VSPagueClient | PID 5676 UP |
| Electron ERP | **ausente** |

---

## 4. Encerramento

- Gate real: **não aberto** (já estava fechado).
- Operação ativa: **nenhuma** (PDV/Host off).
- Segunda tentativa / crédito / PIX / parcelamento / estorno: **não**.
- Commit / push: **não**.

**Para o Product Owner:** a autorização de 1× débito CRT R$ 1,00 **não foi consumida**. Reexecução exige CDS PDV aberto no banco `dados`, NativeHost VALIDATED com DLL/PinPad/terminal confirmados, e só então abertura pontual do gate para a única CRT de R$ 1,00.
