# SEQ-02-S2-COR-05 — AUDITORIA TECH LEAD

**Data:** 2026-12-10  
**Modo:** SOMENTE LEITURA (código/testes do repositório não alterados)  
**Referência:** `SEQ-02-S2-COR-05-RELATORIO.md`  
**S3:** **NÃO AUTORIZADA / NÃO INICIADA**

---

## STATUS FINAL: REPROVADA — CORREÇÕES/EVIDÊNCIAS NECESSÁRIAS

A COR-05 **resolve a corrida entre persistências/confirm/cancel do próprio `VendaAguardandoTefService`** (evidência forte: 10× sequencial, suite 119 PASS).  
Porém o critério obrigatório desta auditoria — **nenhuma operação externa na conexão singleton pode interferir na TX protegida** — **não é atendido**: dezenas de outros módulos ainda executam `BEGIN IMMEDIATE`/`COMMIT`/`ROLLBACK` no mesmo `database.js` **fora** de `withSharedSqliteConnLock`.

---

## 0. Restrições

| Item | Cumprimento |
|---|---|
| Não alterar código/testes | Cumprido |
| Sem migration / banco oficial / TEF financeiro / SEFAZ / commit | Cumprido |
| Worktree preservada | Cumprido |

**Suíte reexecutada:**

```text
node --test tests/pdv/seq-02-s1-*.test.js tests/pdv/seq-02-s2-*.test.js \
  tests/vendas/seq-02-s2-cor-03-stamp-server.test.js \
  tests/vendas/seq-02-s2-cor-04-autoridade-isolamento.test.js \
  tests/vendas/seq-02-s2-cor-05-concorrencia-persistencia.test.js
→ 119 pass / 0 fail
```

**Sondagens ad-hoc (fora do repo, DB isolado):** rajada 10; persist∥cancel outra venda; `BEGIN IMMEDIATE` externo sem lock.

---

## 1. Rastreamento da conexão singleton

### 1.1 Fonte

- `backend/database.js` → `const db = new sqlite3.Database(DB_PATH, …)`
- PRAGMAs: `busy_timeout=30000`, `journal_mode=WAL`, `foreign_keys=ON`
- Export singleton consumido por rotas/serviços via `require('../database')` / `require('../../database')`

### 1.2 `BEGIN IMMEDIATE` / TX fora do lock COR-05 (amostra não exaustiva)

| Módulo | Observação |
|---|---|
| `VendaPagamentoService.js` | `BEGIN IMMEDIATE` + COMMIT/ROLLBACK no mesmo `db` |
| `VendaCancelamentoService.js` | idem |
| `VendaFinanceiroService.js` | idem |
| `VendaDevolucaoService.js` | idem |
| `PdvPrecoCadastroService.js` | idem |
| `rotas/caixa.js`, `compras.js`, `financeiro.js`, `contas_receber.js`, `produtos.js` | idem |
| `tefRepository.js`, `destaxaContinuidadePersistencia.js` | TX próprias (às vezes outra conexão) |
| `PedidoRepository.js`, `FechamentoFiscal*.js`, `MotorFinalizacaoVenda.js`, … | idem |
| **`VendaAguardandoTefService.js`** | **Único** que usa `withSharedSqliteConnLock` antes de `beginImmediateSafe` |

### 1.3 Critério de cobertura integral

| Pergunta | Resultado |
|---|---|
| Algum consumidor executa TX sem o lock? | **Sim** — maioria do backend |
| Operação externa pode interferir na TX “protegida”? | **Sim** — na mesma conexão, statements de outro handler entram na TX aberta ou disparam BEGIN/ROLLBACK concorrente |
| Sondagem | `BEGIN IMMEDIATE` externo durante janela de persistência **não** é barrado pelo mutex (`externalBeginErr: null`) |

**Seção 1: REPROVADO** (lock opt-in no serviço, não na conexão)

---

## 2. Auditoria do mutex `withSharedSqliteConnLock`

```135:148:backend/services/vendas/VendaAguardandoTefService.js
function withSharedSqliteConnLock(fn) {
  const anterior = filaSqliteConnShared;
  let liberar;
  const gate = new Promise((resolve) => {
    liberar = resolve;
  });
  filaSqliteConnShared = anterior.then(() => gate, () => gate);
  return anterior.catch(() => undefined).then(async () => {
    try {
      return await fn();
    } finally {
      liberar();
    }
  });
}
```

| Aspecto | Avaliação | Classificação |
|---|---|---|
| Fila FIFO in-process | Encadeamento `Promise` + gate | **APROVADO** (entre opt-ins) |
| Exclusão mútua real entre callers do lock | Sim | **APROVADO** |
| `finally` libera sempre | Sim | **APROVADO** |
| Propagação de erros | `await fn()` propaga; fila não trava | **APROVADO** |
| Rejeições perdidas na fila | `anterior.catch(() => gate)` / `.catch(() => undefined)` evita stall | **APROVADO** |
| Deadlock reentrante | Reentrada no **mesmo** lock na mesma cadeia **deadlockaria** (não há reentrancy) | **PENDENTE** / risco residual |
| Mesma instância em persist/confirm/cancel | Uma `filaSqliteConnShared`; 3 call sites | **APROVADO** |
| Cobertura de toda a vida da TX no serviço | Lookup+BEGIN…COMMIT dentro do lock | **APROVADO** (serviço) |
| Proteção contra TX de outros módulos | Não | **REPROVADO** |
| `beginImmediateSafe` ROLLBACK de “órfã” | Ainda pode abortar TX deixada por código externo | risco residual |

**Seção 2: APROVADO para serialização interna do serviço; REPROVADO como mutex da conexão.**

---

## 3. Concorrência e consistência

### 3.1 Teste automatizado COR-05

`tests/vendas/seq-02-s2-cor-05-concorrencia-persistencia.test.js`:

- `CDS_TEST_ISOLAR_BANCO=1`
- Chama `persistirAguardandoTef` / `persistirAguardandoTefSequencial` reais
- Asserts diretos em `vendas` / `vendas_itens` / `idempotency_response_json`
- **Não** se limita a `resolverRespostaAposConflitoIdempotencia`

### 3.2 Resultados

| # | Cenário | Evidência | Classificação |
|---|---|---|---|
| 1 | 2× sequencial mesma chave | Suite: ambos 200, 1 venda, stamp DB | **APROVADO** |
| 2 | 2× unitário | Suite: ambos 200, sem stamp | **APROVADO** |
| 3 | Seq × unitário | 409 sem promoção | **APROVADO** |
| 4 | Duas chaves | 2 vendas | **APROVADO** |
| 5 | Falha mid-TX (FK) | 500 + 0 vendas na chave | **APROVADO** |
| 6 | Recuperação pós-rollback | Nova chave OK | **APROVADO** |
| 7 | Rajada ≥10 mesma chave | Sondagem: **10×200**, sameId, 1 venda, 1 item, stamp DB | **APROVADO** |
| 8 | Persist ∥ cancel outra venda | Sondagem: persist stamped + cancelada | **APROVADO** (ambos no lock) |

HTTP ≡ banco nos cenários acima (sem stamp inventado; sem duplicata de chave).

**Seção 3 (corrida do serviço): APROVADO**

---

## 4. Escopo real do lock

| Afirmação | Veredito |
|---|---|
| Backend Node do processo usa o mesmo singleton | **Sim** |
| Lock protege só callers opt-in do serviço | **Sim** |
| Lock protege toda a conexão | **Não** |
| Multiprocesso / 2ª instância Electron | **Não protegido** (só WAL/busy_timeout) — **não declarado** |

**Seção 4: APROVADO o disclaimer in-process; REPROVADO se interpretado como proteção da conexão.**

---

## 5. GET real + JWT

Incluído na suíte COR-05:

- `require('./backend/rotas/tef')` + `verificarToken`
- JWT via `getJwtSecret()`
- 200 autorizado / 403 sem vazamento / 401 sem token / query não eleva

Preserva COR-04. **APROVADO**

---

## 6. Empresa/unidade

| Item | Status |
|---|---|
| Schema padrão sem `empresa_id`/`unidade_id` em `vendas` | Confirmado (teste COR-05) |
| Claims JWT inventados / query como autoridade | **Não** |
| Migration | **Não** |
| Isolamento multiempresa/unidade | **PENDENTE** — **não aprovado** |
| Isolamento terminal/sessão/operador | Mantido aprovado |

---

## 7. Regressão — classificação da suíte (119 PASS)

| Categoria | Papel | Conta como prova COR-05 conexão? |
|---|---|---|
| Unitários / máquina PDV (S1–S2) | Regressão | Não |
| Estruturais / `assert.match` (COR-01–04) | Contrato source | **Não** integração |
| HTTP harness COR-04 (réplica política) | Auxiliar | **Não** = rota real |
| Persistência + concorrência COR-05 | Integração real serviço | **Sim** (serviço) |
| JWT + router `tef.js` COR-05 | Integração real GET | **Sim** |
| Prova de exclusão de **todos** os BEGIN do processo | — | **Ausente** |

---

## 8. Falhas / pendências que bloqueiam encerramento da S2

1. **Lock não é da conexão:** `VendaPagamentoService`, caixa, compras, cancelamento genérico, etc. continuam com TX no singleton sem a fila → critério §1 **REPROVADO**.  
2. **Risco de interferência cross-módulo** permanece (mesmo processo, mesmo arquivo SQLite).  
3. **Multiprocesso** explicitamente fora — OK se documentado; não basta sozinho para aprovar §1.  
4. **Empresa/unidade** continua pendente (não bloqueante sozinho se §1 falhasse; mantido explícito).

O que **está efetivo** e deve ser preservado: serialização das três operações do serviço; testes de race/rajada; GET JWT real; COR-03/04.

---

## 9. Decisão

| Pergunta | Resposta |
|---|---|
| Encerrar S2? | **NÃO** |
| Iniciar S3? | **NÃO** |
| Status | **REPROVADA — CORREÇÕES/EVIDÊNCIAS NECESSÁRIAS** |

**Orientação (sem implementar):** estender a serialização ao **ponto único de TX da conexão singleton** (ou fila global de `BEGIN` no `database.js` / wrapper obrigatório), ou isolar conexão dedicada com garantia de não compartilhar TX com o restante — e provar com teste de interferência cross-módulo (persistência aguardando TEF ∥ `BEGIN` de outro serviço).

**Não iniciar S3.**
