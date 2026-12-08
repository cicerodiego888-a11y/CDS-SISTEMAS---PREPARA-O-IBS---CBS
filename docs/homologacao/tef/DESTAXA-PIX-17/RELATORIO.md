# DESTAXA-PIX-17 — Bootstrap de recuperação e consolidação do ciclo PIX

**Data:** 2026-12-08  
**Status:** implementação concluída (bootstrap RO + path compartilhado proposto) — **aguardar auditoria do Tech Lead**  
**Proibições (Bloco F):** sem cobrança PIX; sem DLL financeira; sem FINALIZE(9) real; sem consumo de permits; sem sessões operacionais; sem alterar venda 25 / TEF #11; sem escrita no banco oficial; sem migrations/seeds; sem gates/allowlist; sem apagar evidências; sem commit/push

---

## 1. Configuração do caminho compartilhado proposta

| Modo | Ativação | Path | Compartilhado |
| --- | --- | --- | --- |
| `OVERRIDE_ENV` | `CDS_TEF_PIX_CICLO_DIR=<dir>` | dir informado | sim |
| `PROGRAMDATA` | `CDS_TEF_PIX_CICLO_USE_PROGRAMDATA=1` | `%PROGRAMDATA%\MercantilFiscal\tef\pix-ciclo` | sim |
| `LOCALAPPDATA_COMPAT` | **default produção** | `%LOCALAPPDATA%\CDS-SISTEMAS\tef` | não (por usuário) |

**Compatibilidade:** o default **não** muda sozinho. ProgramData só entra com flag/override explícitos (Bloco A.5).

Funções: `proporCaminhoCompartilhadoCiclo`, `resolverDirCicloPix`, `diagnosticarPersistenciaCiclo`.

Migração opcional: se flag/override ativo e destino vazio, copia legado LOCALAPPDATA → destino **sem apagar** o legado (`migrarCacheLegadoSeNecessario`).

Lock, backup de corrupção e escrita atômica (tmp+rename) **preservados**.

---

## 2. Evidência do rebuild a partir das fontes oficiais

Fluxo em `bootstrapRecuperacaoCicloPix` → hook `TefManager.garantirRecuperacao`:

1. Garantir dir + permissão R/W do cache  
2. Migrar legado se aplicável  
3. **SELECT** PIX em `tef_transacoes`  
4. Ledger TEF-28 **readonly** (`lerLedgerSnapshotReadOnly`)  
5. `mapearDivergencias` (cache × DB × ledger)  
6. `reconstruirCicloDeFontesOficiais` (só JSON ciclo)  
7. `recuperarOperacoesPendentesPosRestart` (consulta/classificação)

Testes 6/8/10/14 comprovam rebuild: DB aprovado+NSU → `APROVADO`; pendente → `RECONCILIACAO_PENDENTE`; repetição idempotente.

---

## 3. Evidência de SELECT somente leitura

`tefRepository.listarTransacoesPixParaRecuperacaoCiclo`:

```sql
SELECT id, status, nsu, autorizacao, tipo, valor, venda_id, provedor,
       codigo_resposta, mensagem_resposta, criado_em, atualizado_em
FROM tef_transacoes
WHERE lower(COALESCE(tipo, '')) LIKE '%pix%'
ORDER BY id DESC
LIMIT 200
```

Sem `UPDATE`/`INSERT`/`DELETE` no corpo da função (assert no teste 11).  
`select.somenteLeitura: true` e `escritaBancoOficial: false` no retorno do bootstrap.

---

## 4. Testes multiusuário e concorrência

Suite: `tests/tef/destaxa-pix17-bootstrap-recuperacao.test.js`

| # | Cenário | Resultado |
| --- | --- | --- |
| 1–2 | Path proposto / flags | OK |
| 3 | Dois usuários Windows (risco LOCALAPPDATA) | OK |
| 4 | Dois processos / lock | OK |
| 5 | Reinicialização durante PIX | OK (0 comandos financeiros) |
| 6 | JSON ausente | OK |
| 7 | JSON corrompido | OK (bloqueia nova cobrança) |
| 8 | Divergência DB × ledger × cache | OK |
| 9 | Concorrência R/W + atomic | OK |
| 10 | Recuperação repetida | OK |
| 11–14 | SELECT RO / wiring / CONSUMED / pendente | OK |

Regressão PIX-10…16 + PIX-17:

```text
102 tests / 102 pass / 0 fail
```

---

## 5. Mapa de divergências

Reutilizado de PIX-16 (`mapearDivergencias`), alimentado no bootstrap com linhas SELECT + permits/slots do ledger:

| Tipo | Regra Bloco C |
| --- | --- |
| `DB_APROVADO_CICLO_BLOQUEANDO` | DB+NSU prevalece → rebuild `APROVADO` |
| `PERMIT_CONSUMED_CICLO_PREPARANDO` | Ledger CONSUMED prevalece |
| `TEF_PENDENTE_SEM_CICLO` | Bloqueio + reconstituição |
| `CORRIDA_APROVACAO_VS_CANCEL_LOCAL` | Preserva aprovação |
| Corrupção de cache | Bloqueia nova cobrança |
| UNKNOWN | Permanece inconclusivo (nunca cancelado) |

---

## 6. Confirmação de zero comandos financeiros

Cada bootstrap retorna:

```json
"seguranca": {
  "comandosFinanceiros": 0,
  "txStart": false,
  "finalize9": false,
  "consumoPermit": false,
  "revogacaoPermit": false,
  "escritaBancoOficial": false,
  "unknownNuncaCancelado": true
}
```

Ledger: `mutado: false`. Recovery: `repetirTxStart: false`.

---

## 7. Pendências para homologação

1. Auditoria TL antes de ativar path ProgramData em produção (`CDS_TEF_PIX_CICLO_USE_PROGRAMDATA=1` ou `CDS_TEF_PIX_CICLO_DIR`).  
2. Validar ACL de escrita em `%PROGRAMDATA%\MercantilFiscal\tef\pix-ciclo` para usuários do PDV.  
3. Gates / FINALIZE(9) real / consumo de permit: permanecem OFF até GO.  
4. Venda 25 / TEF #11: intocados.  
5. Homologação financeira controlada só após auditoria.

---

## Arquivos

| Arquivo | Papel |
| --- | --- |
| `backend/services/tef/destaxa/destaxaPixCicloBootstrap.js` | **novo** — bootstrap RO |
| `backend/services/tef/destaxa/destaxaPixCicloAutomacao.js` | Path compartilhado / resolução |
| `backend/services/tef/tefRepository.js` | SELECT PIX RO |
| `backend/services/tef/TefManager.js` | `garantirRecuperacao` → bootstrap |
| `tests/tef/destaxa-pix17-bootstrap-recuperacao.test.js` | Suite Bloco D/E |
| `docs/homologacao/tef/DESTAXA-PIX-17/RELATORIO.md` | Este relatório |

---

## Critérios de aceite

| Critério | Status |
| --- | --- |
| Path compartilhado proposto sem mudar default | OK |
| Rebuild ligado ao bootstrap de recuperação | OK |
| SELECT somente leitura | OK |
| Ledger sem mutação | OK |
| Zero TX_START / FINALIZE(9) / permit | OK |
| Regras SoT (DB/ledger) | OK |
| Testes + regressão 10–16 | OK (102/102) |
| Aguardar TL | Pendente |
