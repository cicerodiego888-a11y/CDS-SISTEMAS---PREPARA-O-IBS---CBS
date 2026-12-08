# DESTAXA-PIX-13 — Diagnóstico: cancelamento PIX + QR no computador

**Data:** 2026-12-08  
**Tipo:** somente diagnóstico (sem implementação)  
**Status:** aguardar auditoria do Tech Lead antes de corrigir  
**Proibições respeitadas:** sem cobrança, DLL financeira, permit novo, sessão nova, estorno, migration, alteração de produção, commit/push  
**Leitura autorizada:** banco oficial + JSON de config (somente RO)

Evidências geradas (não sobrescrevem logs V$Pague/NativeHost):
- `EVIDENCIA-READONLY.json`
- `EVIDENCIA-TEF11-RO.json`
- scripts `_diag-readonly.js` / `_diag-tef11.js` (RO)

---

## DIAGNÓSTICO 1 — QR permanece no PinPad após cancelamento

### Sintoma
Operador cancela o PIX no PDV; modal fecha / UI libera; QR **continua no PinPad** até timeout do Client (~195s / código `09`/`08` em evidências PIX-08).

### Causa (cadeia)

```
PDV [Cancelar tentativa]
  → __pdvCancelarTentativaTef (pdv.js)
  → POST /vendas/:id/liberar-forma-tef
  → VendaAguardandoTefService.liberarFormaPagamentoTef
  → só camada comercial/DB
  ✗ NativeHost / TX_* / finaliza(9)  — NÃO chamado
```

| Camada | O que faz | O que NÃO faz |
| --- | --- | --- |
| Fechar modal | Esconde UI | Não toca PinPad/DLL |
| Cancelar tentativa | `liberar-forma-tef` / UI `CONFIRMED_CANCELLED` se permitido | Não aborta cobrança Destaxa |
| PinPad / Client | Continua loop QR/pagamento | Só limpa com timeout ou abort protocolar |

Evidência código:
- Botão → `__pdvCancelarTentativaTef` — `pdvTefProcessamentoModal.js` / `pdv.js`
- Backend liberação sem Destaxa — `VendaAguardandoTefService.liberarFormaPagamentoTef`
- NativeHost: só `TX_START | TX_CONTINUE | TX_FINALIZE` — sem `TX_ABORT`
- `cancelarPagamento` Destaxa → política TEF-17 **sem** DLL (`responderCancelamentoSeguro`)
- Ciclo de sucesso usa `finaliza(0)` — **não** cancela cobrança em curso

### Existe cancelamento imediato oficial na DLL 1.83?

| Item | Conclusão |
| --- | --- |
| Opcode dedicado `ABORT_PIX` | **Não** |
| Abort da transação corrente | **Sim:** `finalizaTransacaoDestaxa(confirmacao=9)` (RTF §; `FINALIZACAO_CANCELAR=9`) |
| Ligado ao botão PDV hoje | **Não** |
| Limpeza instantânea do PinPad | **Não garantida** — RTF de cartão mostra Client podendo pedir SIM/NÃO após `finaliza(9)` |
| `FINALIZE(0)` | Confirma tx já aprovada — **não** cancela PIX em espera |
| EST / DEVOLUCAO_PIX | Pós-aprovação — **não** é abort de QR |

### Timeout é esperado?

**Sim**, no desenho atual. Cancelar no PDV ≠ abort no Client. PinPad segue até o Client encerrar (`09`/`08`). Timeout ≠ cancelamento financeiro confirmado (política TEF-17).

Evidência histórica: PIX-08 — QR na maquininha + `TX_CONTINUE` → TIMEOUT/`09` ~195s; TEF marcado `nao_realizada` sem NSU.

Evidência banco (RO): TEF `#11` venda **25** ainda `status=pendente`, sem NSU, `payload_retorno` criptografado (não legível em claro) — consistente com tentativa interrompida só na UI.

### Correção tecnicamente possível (NÃO implementada) + riscos

| Opção | Ideia | Risco financeiro |
| --- | --- | --- |
| **A (recomendada p/ TL)** | No cancel de PIX em curso, emitir `TX_FINALIZE(9)` na mesma sessão NativeHost + reconciliar resultado (`09`/`03`/…); **nunca** liberar nova cobrança enquanto `pendente`/UNKNOWN | Race com pagamento já liquidado no PSP; Client pode pedir confirmação; não tratar `9` como estorno nem `0` como cancel |
| B | Manter só UI + aguardar timeout e reconciliar sem NSU | QR fica minutos; operador pode achar cancelado e gerar **2ª cobrança** |
| C | Usar EST / DEVOLUCAO / `FINALIZE(0)` no cancel de QR | **Alto** — estorno ou confirmação indevida |
| D | Comandos de cartão/senha como “cancel PIX” | Inválido |

**Plano pequeno:** sprint dedicada “abort PIX = finaliza(9) no caminho Cancelar tentativa”, com evidência Destaxa teste 17 (“Cancelar Leitura do QrCode”), sem liberar permit novo até desfecho protocolar.

---

## DIAGNÓSTICO 2 — QR não aparece no computador (PINPAD + COMPUTADOR)

### Sintoma
UI Configuração TEF → Operações com **PINPAD + COMPUTADOR**; PinPad mostra QR; tela do PDV não.

### Valor efetivo da preferência (RO oficial)

| Fonte | Valor |
| --- | --- |
| `C:\ProgramData\MercantilFiscal\dados\config\configuracoes.json` | `pixQrLocalExibicao = TELA_DO_COMPUTADOR` |
| `lerPreferencia()` | `TELA_DO_COMPUTADOR` |
| Normalização `PINPAD + COMPUTADOR` | `TELA_DO_COMPUTADOR` |
| Cópia em `projeto/config/configuracoes.json` | chave vazia/ausente (não é o path de runtime se `DB_DIR`=ProgramData) |

Conclusão: a preferência **está salva corretamente** no JSON oficial. A falha **não** é “salvar errado na UI” no estado atual do disco.

### Cadeia ponta a ponta

```
JSON avançadas (TELA_DO_COMPUTADOR)
  → tefConfigService.obterConfiguracao → GET /tef/configuracao
  → pdvTefContinuidade.obterLocalExibicaoQrPix
  → gate: ehExibicaoQrPix(acao) && localQr === TELA_DO_COMPUTADOR
  → ModalTef.exibirQrPix → canvas .tef-proc-qr
  → displayAck (PinPad via Client — independente do canvas)
```

Scripts PDV presentes: `frontend/pdv/index.html` carrega `pdvTefContinuidade.js` e `pdvTefProcessamentoModal.js`.

### Formato esperado vs RTF Destaxa

| Contrato | Formato |
| --- | --- |
| Parser CDS atual | `tipo=TXT` ou `PNG` (split `\|`); `mensagem` = EMV `00020…` **ou** PNG base64 |
| Exemplo oficial RTF §3 PIX | `mensagem=QRCODE;89504E...;tipo=TXT;PNG;TXT` |

`parseParametrosDestaxa` parte por `;` (`destaxaProtocolo.js`). No literal RTF:

- `mensagem` vira só **`QRCODE`**
- payload hex/PNG e `tipo=TXT;PNG;TXT` quebram
- teste RO: `extrairQrPixDaAcao` no literal RTF → `exibirQrTela: false` (quando `tipoDado` completo `TXT;PNG;TXT`)
- parse da string RTF → `mensagem="QRCODE"`, `exibirQrTela: true` com `pixCopiaCola="QRCODE"` (QR inútil na tela)

PinPad continua ok porque o **Client** já possui o QR completo; `displayAck` só confirma à automação — a pintura do PinPad não depende do canvas CDS.

### Por que `exibirQrPix` não executa ou “não aparece”

Rank de causas (independentes do Diagnóstico 1):

| # | Ponto de falha | Probabilidade | Efeito |
| --- | --- | --- | --- |
| 1 | Runtime `obterLocalExibicaoQrPix` cai em **PINPAD** (GET `/tef/configuracao` falha/401/cache; `pdv.js` **não** injeta a preferência no contexto) | Alta se sessão PDV antiga / token | `displayAck` sim, canvas **não** |
| 2 | Payload RTF `QRCODE;…` truncado pelo split `;` → `exibirQrPix` com texto `"QRCODE"` ou branch sem PNG válido | Alta se DLL manda literal RTF | Modal sem QR legível (“não aparece”) |
| 3 | `exibir_qr_tela` false no adapter (parser estrito) e PDV também não marca QR → branch COLETA+QR não roda | Média | Nem canvas; PinPad só se Client pintar sem depender do branch (menos alinhado à confirmação Destaxa de displayAck) |
| 4 | Electron servindo JS pré-PIX-11/12 | Média se não reiniciou após deploy | Sem branch TELA |
| 5 | Preferência JSON errada | **Baixa agora** (RO confirma TELA) | — |

### Correção recomendada (NÃO implementar nesta sprint)

1. **Captura autorizada (próxima execução):** log/console do `saida` 99 completo + resposta de `GET /tef/configuracao` no momento do PIX + se `exibirQrPix` foi chamado (1 linha de evidência frontend).  
   Faltam hoje: logs V$Pague Client / NativeHost / console PDV da tentativa com QR na maquininha (pastas de log ProgramData não localizadas nesta máquina).
2. **Preferência (pequeno):** injertar `pixQrLocalExibicao` no contexto de `conduzirContinuidade` em `pdv.js` após GET confiável; exigir `response.ok` antes de defaultar PINPAD.
3. **Parser (sprint separada / TL):** tratar prefixo ACBr `QRCODE;` e `tipo` com `;` — **sem alterar nesta etapa** (pedido explícito do Bloco B).
4. Não reconstruir payload inventando EMV; só extrair o segmento correto do contrato Destaxa após TL.

---

## Evidências usadas / faltantes

| Item | Status |
| --- | --- |
| JSON `pixQrLocalExibicao` ProgramData | OK = `TELA_DO_COMPUTADOR` |
| Parser vs RTF (teste RO) | OK — gap confirmado |
| TEF `#11` pendente venda 25 | OK — cancel UI sem desfecho DLL |
| PIX-03 RTF / PIX-08 timeout | OK — docs históricos |
| `saida` 99 real da última tentativa | **Falta** — payload DB criptografado |
| Log V$Pague / NativeHost da tentativa | **Falta** — diretórios padrão não encontrados |
| Console PDV (`exibirQrPix` / GET config) | **Falta** — capturar na próxima execução autorizada |

---

## Critérios de aceite (diagnóstico)

| Critério | Status |
| --- | --- |
| Causas identificadas separadamente | OK |
| Nenhuma TX financeira executada | OK |
| Nenhuma alteração de produção | OK |
| Nenhum estado financeiro presumido | OK (TEF 11 lido como pendente factual) |
| Plano de correção pequeno por problema | OK |

---

## Próximo passo

**Aguardar auditoria do Tech Lead.**  
Não implementar abort `finaliza(9)` nem parser `QRCODE;` sem autorização explícita.
