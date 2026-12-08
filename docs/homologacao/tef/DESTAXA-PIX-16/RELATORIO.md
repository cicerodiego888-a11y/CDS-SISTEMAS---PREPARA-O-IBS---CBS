# DESTAXA-PIX-16 — Consolidação da persistência e recuperação do ciclo PIX

**Data:** 2026-12-08  
**Status:** diagnóstico + hardening do cache local concluídos — **aguardar auditoria do Tech Lead**  
**Proibições (Bloco E):** sem cobrança PIX; sem FINALIZE(9) real; sem consumo de permits; sem sessões operacionais; sem alterar venda 25 / TEF #11; sem escrita no banco oficial; sem migrations/seeds; sem ativar gates; sem alterar allowlist; sem apagar evidências; sem commit/push

---

## 1. Diagnóstico da fonte de verdade

| Camada | Store | Path típico | Papel |
| --- | --- | --- | --- |
| **SoT financeira** | `tef_transacoes` (+ `tef_logs`) | `%PROGRAMDATA%\MercantilFiscal\dados\mercadao.db` | status, NSU, autorização, payload |
| **SoT permits/slots** | Ledger TEF-28 | `%LOCALAPPDATA%\CDS-SISTEMAS\tef\destaxa-homologacao-tef28.json` | ISSUED/CONSUMED, `TEF27-PIX`, lock+tmp/rename |
| **Cache FSM** | Ciclo automação | `%LOCALAPPDATA%\CDS-SISTEMAS\tef\destaxa-pix-ciclo-automacao.json` (ou `CDS_TEF_PIX_CICLO_DIR`) | UI, estados PIX-15, backoff recovery |

**Veredito:** o JSON de ciclo **não** é fonte financeira. Em conflito: DB/`nsu` vence ciclo; ledger `CONSUMED` vence política simulada.

Constante de código: `FONTES_VERDADE` em `destaxaPixCicloAutomacao.js`.

---

## 2. Mapa de divergências

Detectadas por `mapearDivergencias` (fixtures / readonly):

| Tipo | Cenário | Severidade | Resolução proposta |
| --- | --- | --- | --- |
| `CICLO_SEM_TEF_TRANSACAO` | JSON tem op; DB sem linha | alta | Rebuild / RECONCILIACAO; sem TX_START |
| `DB_APROVADO_CICLO_BLOQUEANDO` | DB aprovado+NSU; ciclo UNKNOWN | crítica | SoT financeira → APROVADO/ENCERRADO |
| `CORRIDA_APROVACAO_VS_CANCEL_LOCAL` | Ciclo cancelado; DB aprovado | crítica | Preservar aprovação |
| `TEF_PENDENTE_SEM_CICLO` | DB pendente; JSON ausente | média | Recriar ciclo; trava TEF-14 no DB |
| `PERMIT_CONSUMED_CICLO_PREPARANDO` | Ledger CONSUMED; ciclo PREPARANDO | alta | Ledger vence; não reutilizar |
| `PERMIT_ISSUED_EXPIRADO` | ISSUED expirado | média | Revogar/bloquear no ledger; não apagar |
| `SLOT_AGUARDANDO_VINCULO` | Slot TEF27-PIX preso | média | Slot recovery ↔ DB |
| Multi-user Windows | Ciclo/ledger por `LOCALAPPDATA`; DB por máquina | estrutural | `CDS_TEF_PIX_CICLO_DIR` em pasta de máquina |
| Dois processos | Race write | alta | Lock + tmp+rename (implementado no cache) |
| JSON corrupto/ausente | Perda silenciosa pré-PIX-16 | alta | Backup `.corrupt.*.bak` + rebuild |

---

## 3. Proposta de persistência definitiva

**Sem migration nesta sprint:**

1. Manter `tef_transacoes` como SoT financeira.  
2. Manter ledger TEF-28 como SoT de permits/slots.  
3. Tratar ciclo JSON como **cache reconstruível** (`reconstruirCicloDeFontesOficiais`).  
4. Hardening já aplicado no cache: **file lock** + **tmp+rename** + backup de corrupção + RMW sob lock.  
5. Config recomendada: `CDS_TEF_PIX_CICLO_DIR` sob pasta de máquina (ex. alinhada a ProgramData), eliminando split multi-user.  
6. Bootstrap de recovery: ler DB + ledger (readonly) → rederivar ciclo; append auditoria `REBUILD_FROM_OFFICIAL`.  
7. Futuro (somente com GO TL): eventual coluna/tabela de FSM no SQLite oficial — **fora do escopo** até auditoria.

---

## 4. Contrato de consulta para reconciliação

`CONTRATO_CONSULTA_RECONCILIACAO` / `contratoConsultaReconciliacao()`:

| Item | Valor |
| --- | --- |
| Exports DLL 1.83 no CDS | `iniciaClientDestaxa`, `iniciaTransacaoDestaxa`, `continuaTransacaoDestaxa`, `finalizaTransacaoDestaxa` |
| Consulta de resultado anterior na DLL | **false** (não existe no contrato integrado) |
| `DestaxaRealAdapter.consultarTransacao` | herda BaseAdapter → `suportado: false` |
| Consultas seguras idempotentes | SELECT em `tef_transacoes`; ledger RO; ciclo local; NativeHost STATUS/LOAD (saúde, não financeiro) |
| Proibido na recuperação | TX_START, nova cobrança, FINALIZE(0), 2º FINALIZE(9) sem evidência, consumir permit |
| UNKNOWN → cancelado | **proibido** |
| Nova cobrança | só após resolução segura |

`recuperarOperacoesPendentesPosRestart` permanece com `comandosFinanceiros: 0` e `repetirTxStart: false`. Pode receber snapshots readonly `tefTransacoes`/`ledgerPermits` para rebuild antes de listar.

---

## 5. Evidências dos testes

```bash
node --test `
  tests/tef/destaxa-pix16-persistencia-recuperacao.test.js `
  tests/tef/destaxa-pix15-ciclo-automacao.test.js `
  tests/tef/destaxa-pix15-abort-finalize9.test.js
→ 51/51 PASS
```

Cobertura Bloco D:

1. Reinicialização durante PIX  
2. Dois processos / lock concorrente  
3. Usuários Windows / LOCALAPPDATA  
4. Arquivo ausente  
5. Arquivo corrompido + backup + rebuild  
6. Divergência JSON × DB/ledger  
7. Permit ISSUED  
8. Permit CONSUMED  
9. UNKNOWN  
10. Aprovação durante cancelamento  
11. Recuperação idempotente com evidência oficial  
12. Contrato de consulta DLL  
13. Atomicidade tmp+rename  
14. ISSUED expirado (mapa)

---

## 6. Pendências para homologação real

1. Auditoria TL antes de qualquer gate real / FINALIZE(9) / consumo de permit.  
2. Decidir path compartilhado de produção (`CDS_TEF_PIX_CICLO_DIR`).  
3. Ligar `garantirRecuperacao` ao rebuild com SELECT real de `tef_transacoes` (readonly) — wiring operacional sob GO.  
4. Não declarar automação real de permits até evidência autorizada de execução.  
5. Encerramento de ISSUED expirados continua no procedimento ledger TEF-28 (não no ciclo).  
6. Venda 25 / TEF #11 permanecem intocados.  
7. Avaliar (só pós-TL) se FSM deve migrar para SQLite oficial.

---

## Bloco C — Permits (resumo)

| Aspecto | Política local (ciclo) | Ledger oficial TEF-28 |
| --- | --- | --- |
| Mutação nesta sprint | Nenhuma | Não alterado |
| CONSUMED | `NAO_REUTILIZAR` | `TEF28_PERMIT_JA_CONSUMIDO` |
| ISSUED expirado | mapa `PERMIT_ISSUED_EXPIRADO` | revogação/BLOQUEADO por sessão |
| Histórico | `nuncaApagarHistorico` | eventos preservados |
| Automação real comprovada | **Não** | Aguarda evidência + TL |

---

## Arquivos

| Arquivo | Papel |
| --- | --- |
| `backend/services/tef/destaxa/destaxaPixCicloAutomacao.js` | Lock, atomic write, divergências, rebuild, contrato consulta |
| `tests/tef/destaxa-pix16-persistencia-recuperacao.test.js` | Suite Bloco D |
| `docs/homologacao/tef/DESTAXA-PIX-16/RELATORIO.md` | Este relatório |

**Não alterados:** `mercadao.db`, ledger TEF-28 em disco de produção, gates, allowlist, venda 25 / TEF #11.

---

## Critérios de aceite

| Critério | Status |
| --- | --- |
| Fonte de verdade diagnosticada | OK |
| Divergências mapeadas | OK |
| Persistência definitiva proposta (sem migration) | OK |
| Contrato de consulta documentado | OK |
| Testes Bloco D | OK (51 pass com regressão PIX-15) |
| Sem operação financeira real | OK |
| Aguardar TL | Pendente |
