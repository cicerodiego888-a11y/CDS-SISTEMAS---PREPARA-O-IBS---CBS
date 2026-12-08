# DESTAXA-TESTES-13B — Validação da integração persistente de auditoria

**Data:** 2026-12-07  
**Tipo:** Auditoria de integração **read-only**  
**Pré-condição:** DESTAXA-TESTES-13A  
**Escopo:** Código + contratos de fluxo — **sem** alteração de código/dados, **sem** banco oficial, **sem** decrypt/rewrap/permits/TX

---

## 1. Veredito executivo

A deduplicação persistente **está conectável e é ativada por default lazy** no fluxo oficial de leitura TEF (`montarLinhaPayloadIndecifravel` → `registrarFalhaDescriptografia` → `obterConsultaPersistentePadrao` → `tefRepository.consultarAuditoriaPayloadIndecifravel` → `tef_logs`).

Porém:

1. **Ninguém no ERP chama** `definirConsultaPersistenteAuditoriaPayloadIndecifravel` na inicialização.
2. **Ninguém no ERP chama** `hidratarDedupAuditoriaPayloadIndecifravel` — a sobrevivência a reinício depende só da **consulta sob demanda** a `tef_logs`, não de preload.
3. O retorno síncrono de `registrarFalhaDescriptografia` pode reportar `registrado: true` **antes** da consulta/gravação assíncrona concluir — risco de **confundir intenção de auditoria com sucesso de persistência**.
4. Falha de gravação em `tef_logs` **não** reverte o marcador em memória → dedup local pode mascarar ausência de trilha persistida.
5. Guards financeiros **não** dependem do sucesso da auditoria — **não há enfraquecimento** dos controles TEF se a auditoria falhar.

---

## 2. Bloco A — Rastreamento de integração

### 2.1 Pontos de chamada (grep total do workspace)

| API | Chamadores de produção | Chamadores de teste |
| --- | --- | --- |
| `definirConsultaPersistenteAuditoriaPayloadIndecifravel` | **Nenhum** | `tef-payload-integridade-13.test.js`, `tef-payload-integridade-13a.test.js` (quase sempre `null` para desligar auto) |
| `hidratarDedupAuditoriaPayloadIndecifravel` | **Nenhum** | Somente `tef-payload-integridade-13a.test.js` |
| `definirEmissorAuditoriaPayloadIndecifravel` | **Nenhum** | Testes 13/13A (mock) |
| `consultarAuditoriaPayloadIndecifravel` | Exportada em `tefRepository`; usada pelo **default lazy** em `tefPayloadIntegridade.obterConsultaPersistentePadrao` | Testes indiretos |
| `montarLinhaPayloadIndecifravel` / `registrarFalhaDescriptografia` | `tefRepository` (listagens / `obterTransacaoPorId` / recovery externa) | Testes 13/13A |

### 2.2 Quem configura o provider persistente?

**Nenhuma etapa oficial configura explicitamente.**

Configuração efetiva:

| Estado de `_consultaPersistente` | Comportamento |
| --- | --- |
| `undefined` (**default de fábrica**) | `resolverConsultaPersistente()` → `obterConsultaPersistentePadrao()` → bind em `tefRepository.consultarAuditoriaPayloadIndecifravel` |
| `null` / `false` | Consulta persistente **desligada** (só memória/inflight + emit síncrono) — usado pelos testes unitários |
| `function` | Custom (só testes 13A) |

Emissor: idem lazy — se não houver override, `obterEmissor()` usa `tefRepository.registrarLog`.

### 2.3 Inicialização do `TefManager` / serviços TEF

`TefManager` constructor (`backend/services/tef/TefManager.js`):

1. Timeout, maps de pendência, Native Host client, chave pública de reconciliação.
2. `configurarProvedorBootstrapSeguranca`.
3. Se `recuperarNoInicio !== false`: `setImmediate(() => this.garantirRecuperacao())`.
4. **Não** referencia `tefPayloadIntegridade` para consulta/hidratação/emissor.

Singleton: `module.exports = new TefManager()` em `TefManager.js`; `backend/services/tef/index.js` reexporta o mesmo.

`tefPendenciasService` / guards / adapters **não** configuram a consulta persistente.

### 2.4 Ordem relativa à primeira consulta TEF

Fluxo oficial típico pós-require do singleton:

```text
require(TefManager)
  → new TefManager()
  → setImmediate(garantirRecuperacao)
       → recarregar/listar pendentes
            → tefRepository.decodificarPayloadsTransacao / listarOperacoesExternas...
                 → catch decrypt → montarLinhaPayloadIndecifravel
                      → registrarFalhaDescriptografia   ← PRIMEIRA oportunidade de auditoria
                           → (lazy) obterConsultaPersistentePadrao()
                           → consulta async tef_logs + emit
```

Conclusões de ordem:

| Pergunta | Resposta comprovada no código |
| --- | --- |
| Provider configurado antes da 1ª consulta TEF? | **Não há configuração explícita.** O default `undefined` já habilita lazy **no momento** da 1ª `registrarFalhaDescriptografia`. |
| Hidratação antes da 1ª dedup? | **Não.** `hidratarDedup...` nunca roda no ERP. Após reinício, memória começa vazia; a 1ª dedup “persistente” ocorre **dentro** de `registrarFalhaDescriptografia` via consulta async a `tef_logs`. |
| Caminho só-memória no oficial? | **Sim, em condições:** `transacaoId == null` (pula ramo persistente); falha ao carregar `consultarAuditoriaPayloadIndecifravel`; ou se alguém chamar `definirConsultaPersistente...(null)` (hoje só testes). No default de produção, o ramo persistente **tenta** rodar quando há `transacaoId`. |

### 2.5 Diagrama de integração real

```text
[tefRepository decrypt fail]
        │
        ▼
montarLinhaPayloadIndecifravel  ──► linha com payloadIndecifravel=true (sempre)
        │
        ▼
registrarFalhaDescriptografia
        │
        ├─ hit memória / inflight → return deduplicado (sem novo emit)
        │
        ├─ marca memória + inflight  ← ANTES da persistência
        │   return { registrado:true }  ← síncrono, otimista
        │
        └─ async (default):
              consultarAuditoriaPayloadIndecifravel(tef_logs)
                 ├─ existe → NÃO emite; atualiza correlacaoId
                 └─ não existe / erro consulta → _emitirAuditoria → registrarLog
```

---

## 3. Bloco B — Falhas de infraestrutura

| Cenário | Comportamento observado no código | Risco |
| --- | --- | --- |
| `tef_logs` / DB indisponível na **consulta** | Callback com `error` → `resolve({ existe: false })` → tenta **emitir** de novo | Pode gerar tentativa de insert sob DB ruim; **não** trata erro de consulta como “já auditado” |
| Consulta ok, log **já existe** | `existe: true` → não emite; memória alinhada ao `correlacaoId` persistido | Dedup pós-reinício **funcional** (caminho feliz) |
| Gravação (`registrarLog`) falha | Callback do emit é `() => {}`; catch engole throw; **memória já marcada** | Próximas leituras: `deduplicado: true` **sem** linha em `tef_logs` → **sucesso aparente de dedup ≠ trilha persistida** |
| Duas chamadas concorrentes | 1ª cria inflight+memória; 2ª retorna `camada: 'inflight'` | Evita double-emit na mesma janela; se a 1ª falhar ao gravar, a 2ª já “confiou” na dedup |
| Reinício após gravação ok | Memória vazia; consulta encontra log; não reemite | **Comprovado por código + testes 13A** (não lido banco oficial nesta auditoria) |
| Mesmo evento após reinício **sem** log (gravação anterior falhou) | Consulta `existe: false` → nova tentativa de emit | Pode criar a trilha na 2ª chance; se DB ainda falha, continua sem trilha |
| Retorno síncrono vs async | `registrado: true` mesmo quando o ramo async ainda vai descobrir `existe: true` e **não** persistir | Consumidor de `_auditoriaPayloadIndecifravel` pode interpretar como “novo registro” indevidamente |

### Confusão falha ↔ sucesso de auditoria?

**Sim, parcialmente:**

1. Retorno imediato `registrado: true` / `deduplicado: false` **não espera** o resultado da consulta/insert.
2. Falha de insert + chave em memória ⇒ leituras seguintes reportam `deduplicado: true` como se a auditoria tivesse sido bem-sucedida.
3. Isso **não** altera `status` da TEF nem limpa `payloadIndecifravel` — o efeito é só sobre a **trilha de auditoria**, não sobre o estado financeiro.

Estado financeiro: `montarLinhaPayloadIndecifravel` sempre devolve marcador de integridade; `registrarFalhaDescriptografia` documenta explicitamente que **não altera status**.

---

## 4. Bloco C — Garantias de segurança

| Garantia | Evidência |
| --- | --- |
| Sem segredo / plaintext / ciphertext no log de auditoria | `payloadAuditoria` contém apenas `correlacaoId`, `codigoFalha`, `origemConsulta`, `integridadePayload`, `registradoEm`, `idempotency_key` opcional |
| Ciphertext na linha de leitura | `payload_retorno_criptografado` permanece na **linha em memória** do soft-fail; **não** é passado a `_emitirAuditoria` |
| Dedup não funde transações diferentes | Chave = `transacaoId\|codigoFalha\|origemConsulta` |
| Origens distinguíveis | `listarTransacoesPendentes`, `obterTransacaoPorId`, `listarOperacoesExternasParaRecuperacao`, etc. entram como `origemConsulta` distintas |
| Auditoria não libera operações financeiras | Guards (`exigirPayloadFinanceiroLegivel`, `tefExternalOperationGuard`, marcador no adapter) olham `payloadIndecifravel` / integridade — **independentes** do resultado do log |
| Indisponibilidade da auditoria não enfraquece guards | Se emissor/consulta falharem, a linha ilegível continua ilegível; bootstrap/blockedIdentities / fail-closed permanecem |

---

## 5. Critérios de aceite

| # | Critério | Status |
| --- | --- | --- |
| 1 | Integração persistente no fluxo oficial | **PARCIAL / OK com ressalva** — ligada por **default lazy**, sem wiring explícito em `TefManager` |
| 2 | Ordem de inicialização comprovada | **OK** — sem config/hidratação no ctor; 1ª ativação na 1ª falha de decrypt em listagem/recovery |
| 3 | Comportamento de falhas documentado | **OK** (este relatório) |
| 4 | Dedup após reinicialização | **OK no desenho** (consulta `tef_logs`); **sem** hidratação prévia; testes 13A cobrem o mecanismo; **não** revalidado contra banco oficial nesta sprint (read-only / restrição) |
| 5 | Sem enfraquecimento dos controles financeiros | **OK** |
| 6 | Relatório neste path | Este arquivo |

### Ressalvas para o Tech Lead

1. API `hidratarDedupAuditoriaPayloadIndecifravel` é **morta no ERP** — só testes.
2. API `definirConsultaPersistente...` é **morta no ERP** — produção confia no default `undefined`.
3. Semântica de retorno `registrado: true` é **otimista** e pode divergir da persistência real.
4. Falha de `registrarLog` + dedup em memória pode **omitir** trilha persistente sem alarme.
5. Caminho só-memória existe (e é forçado nos unit tests); no default de produção o ramo persistente roda quando há `transacaoId`.

---

## 6. Restrições cumpridas

Somente leitura. Sem alteração de código, banco oficial/WAL/SHM, migrations, seeds, decrypt/rewrap, permits/leases, TX financeiras, TEF #1/ciphertext, commit/push.

---

## 7. Encerramento

Auditoria 13B concluída. Integração persistente **existe e é alcançada pelo fluxo oficial de soft-fail**, mas **não** via inicialização explícita nem hidratação de processo. Controles financeiros permanecem fail-closed independentemente da auditoria.

**Parar. Não alterar código ou dados. Aguardar decisão do Tech Lead.**
