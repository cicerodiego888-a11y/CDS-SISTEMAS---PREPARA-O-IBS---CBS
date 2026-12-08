# DESTAXA-PIX-10 — Diagnóstico: LOCAL DE EXIBIÇÃO DO QR CODE PIX

**Tipo:** somente diagnóstico (sem implementação de UI/parser/produção)  
**Data:** 2026-12-08  
**Status:** aguardar aprovação do Tech Lead antes de implementar  
**Proibições respeitadas:** sem TX/cobrança/permit/sessão/venda/DLL/gate/allowlist/migration/banco oficial

---

## 1. Onde as Configurações Avançadas são implementadas

| Camada | Arquivo | Papel |
| --- | --- | --- |
| Entrada ERP | `frontend/erp/js/configuracoes.js` | `loadConfiguracoesAvancadas` / `salvarConfiguracoesAvancadas` → `POST /api/configuracoes-avancadas` |
| Shell UX | `frontend/erp/js/cds-centro-configuracoes.js` | Categorias **Equipamentos** / **Integrações**; atalho “TEF e PinPad” |
| Página TEF | `frontend/erp/pages/ConfiguracaoTEF.html` + `frontend/erp/js/configuracao_tef.js` | Abas Geral, Empresa, Servidor, **PinPad**, Operações (`pix`), etc. |
| API avançadas | `backend/rotas/configuracoes_avancadas.js` + `backend/services/configuracaoService.js` | Persistência JSON (não TEF Destaxa) |

**Organização TEF/PIX hoje:** o Destaxa/TEF **não** mora no JSON das Avançadas; abre página própria a partir do Centro. Operação PIX é flag em `tef_operacoes.pix`. **Não existe** preferência de local de QR.

---

## 2. Como as preferências são persistidas

### Mecanismo A — Configurações Avançadas (JSON)

- Arquivo: `%DB_DIR%\config\configuracoes.json` (`configuracaoService.getConfigPath`)
- Escopo: implantação, módulos, modo fiscal, licença PIX (assinatura CDS), etc.
- **Sem** chaves Destaxa de QR/PinPad display

### Mecanismo B — TEF Destaxa (SQLite relacional — oficial TEF)

| Tabela | Conteúdo |
| --- | --- |
| `tef_configuracao` | provedor, ambiente, timeout, paths, códigos empresa/loja/pdv |
| `tef_servidores` | URL/IP/porta/tokens |
| `tef_pinpads` | habilitado, modelo, porta COM, IP |
| `tef_operacoes` | debito/credito/**pix**/cancelamento… |

API: `GET/POST` via `tefConfiguracao` → `tefConfigService.obterConfiguracao` / `salvarConfiguracao`.

### Mecanismo C — KV genérico `configuracoes`

Chave/valor ERP (logo, backup, CSC…). **Não** é o store TEF Destaxa.

**Conclusão persistência:** a preferência de QR deve usar o **mecanismo B** (`tef_configuracao` ou coluna dedicada já no padrão TEF), **ou** JSON das Avançadas se o TL preferir UX só no Centro — sem inventar tabela nova nesta sprint futura, preferindo coluna/`ALTER` no fluxo TEF já existente **somente após aprovação**.

---

## 3. Proposta da nova configuração

| Campo | Valor proposto |
| --- | --- |
| **Nome UI** | Local de exibição do QR Code PIX |
| **Chave técnica** | `pixQrLocalExibicao` (API camelCase) / coluna `pix_qr_local_exibicao` |
| **Tipo** | `TEXT` / enum string |
| **Valores** | `PINPAD` \| `TELA_COMPUTADOR` |
| **Padrão** | `PINPAD` (compatível com observação de homologação: QR na maquininha) |
| **Escopo** | instalação (singleton `tef_configuracao`, mesmo escopo das demais prefs TEF) |
| **Onde na UI** | Configuração TEF → aba **Operações** (junto de `pix`) **ou** card em Equipamentos/Integrações com deep-link |
| **Ausente/inválido** | tratar como `PINPAD` (não quebrar fluxo atual) |

### Comportamento esperado (especificação futura)

**PINPAD (padrão)**

- Preservar integração Destaxa atual.
- PDV **não** abre modal dedicado de QR (ou só ack sem canvas, se a DLL ainda exigir `displayAck`).
- Continuidade: se vier ação 99 QR, responder `displayAck`/entrada vazia **sem** forçar UI de QR no computador (salvo fallback de segurança se Destaxa exigir AC).

**TELA_COMPUTADOR**

- Capturar retorno QR da continuidade (`mensagem`/`tipo` via `extrairQrPixDaAcao`).
- Exibir no modal TEF PDV (`PdvTefProcessamentoModal.exibirQrPix`) com valor + id da venda.
- Atualizar estado com o resultado da transação; sem segunda cobrança / permit duplicado.
- Fechar/ocultar QR ao APROVADO/NEGADO/CANCELADO (já há `ocultarQrPix`).

---

## 4. Viabilidade de controlar o envio automático ao PinPad

| Evidência | Achado |
| --- | --- |
| RTF Destaxa (homolog PIX-03) | AC deve extrair string QR e **exibir na tela**; continua com entrada vazia |
| Homologação CDS (PIX-08) | QR observado **na maquininha**; banco rejeitou leitura |
| Código CDS | Sem flag para “não enviar ao PinPad”; sempre caminho PDV+`displayAck` quando detecta QR |
| ACBr Destaxa | Evento `QuandoExibirQRCode` no **host** a partir de `automacao_coleta_mensagem` com prefixo `QRCODE;` — exibição na **aplicação**, não prova que o Client deixe de pintar no PinPad |
| Guia mercado (ex. VCash) | “QR no PinPad **e/ou** na tela” — ambíguo; depende do produto Destaxa/Client |

**Veredito:** o CDS **pode** receber o payload QR na `saida` 99 e **decidir se mostra no PDV**. **Não há evidência no repositório** de que o CDS consiga **impedir** o Client Destaxa/V$Pague de também empurrar o QR ao PinPad. Isso é limitação do Client/terminal — **confirmar com Destaxa** antes de prometer “só computador” ou “só PinPad” exclusivos.

`displayAck` = confirmação do ciclo DLL (“AC exibiu”); **não** é seletor de hardware.

---

## 5. Como obter e exibir o QR na tela do computador (estado atual + caminho futuro)

### Fluxo atual (já implementado em parte)

```
TX_START → (saida 99) → parseAcaoSolicitada
  → extrairQrPixDaAcao (tipo TXT|PNG; mensagem = EMV/base64)
  → DestaxaRealAdapter (exibir_qr_tela, pix_copia_cola, pix_qr_png_base64)
  → PDV pdvTefContinuidade: ModalTef.exibirQrPix + POST displayAck
  → TX_CONTINUE (entrada vazia) → … → FINALIZE
```

| Peça | Arquivo |
| --- | --- |
| Parser | `backend/services/tef/destaxa/destaxaProtocolo.js` (`extrairQrPixDaAcao`, `ehExibicaoQrPix`) |
| Ciclo | `destaxaCrtCicloOrquestracao.js` (`pix_qr_ack`) |
| NativeHost | `DestaxaNativeHost.js` / `DestaxaHostBridge.js` / `DestaxaNativeBridge.js` (`TX_CONTINUE`) |
| Adapter | `adapters/DestaxaRealAdapter.js` |
| PDV | `frontend/pdv/js/pdvTefContinuidade.js`, `pdvTefProcessamentoModal.js` |
| Modal legado | `pdv.js` `mostrarModalPixTefPDV` — **sem call sites ativos** no fluxo atual pós-aprovação (removido do caminho feliz) |

### Risco de formato

RTF de exemplo usa `mensagem=QRCODE;…;tipo=TXT;PNG;TXT`. O parser CDS atual espera **payload em `mensagem`** e `tipo=TXT|PNG` (split `|`). Prefixo `QRCODE;` **não** é tratado como ACBr (`msgs[0]==QRCODE`, payload `msgs[2]`). Sprint de implementação deve alinhar parser **somente após TL** — fora do escopo desta entrega.

### UNKNOWN

Fluxo atual não deve fechar venda em `UNKNOWN`/timeout sem NSU; modal TEF mantém estado inconclusivo. Qualquer modo de exibição deve preservar essa regra.

---

## 6. Arquivos que precisarão ser alterados (implementação futura)

**UI / config**

- `frontend/erp/js/configuracao_tef.js` (+ HTML TEF)
- `frontend/erp/js/cds-centro-configuracoes.js` (opcional)

**Persistência / API**

- `backend/services/tef/tefConfigService.js`
- `backend/repositories/tefConfigRepository.js`
- `backend/controllers/tefConfiguracaoController.js`
- `backend/database.js` — **somente** se TL aprovar coluna via `ALTER` existente (esta sprint **não** executa)

**Runtime**

- `destaxaCrtCicloOrquestracao.js`
- `destaxaProtocolo.js` / `destaxaContinuidadeContrato.js` (política `exibirQrTela` × preferência)
- `DestaxaRealAdapter.js`
- `frontend/pdv/js/pdvTefContinuidade.js`
- `frontend/pdv/js/pdvTefProcessamentoModal.js`

**Testes**

- `tests/tef/tef-pix-tef-01-destaxa.test.js`, `pix-destaxa-fluxo-completo.test.js`
- Novo: `tests/tef/destaxa-pix10-local-exibicao-qr.test.js` (esqueleto diagnóstico abaixo)

**Fora do CDS (Destaxa)**

- Client V$Pague / `.conf` / firmware PinPad — se exclusividade PinPad vs tela for obrigatória

---

## 7. Testes e resultados

Arquivo preparado: `tests/tef/destaxa-pix10-local-exibicao-qr-diagnostico.test.js`

| Caso | Resultado nesta sprint |
| --- | --- |
| Preferência inexistente hoje | **Passa** — `mapearConfiguracaoSaida` sem `pixQrLocalExibicao` |
| Extrair QR TXT/PNG válidos | **Passa** (parser atual RO) |
| QR inválido / incompleto | **Passa** — `exibirQrTela=false` |
| Formato `QRCODE;payload;…` (ACBr) | **Passa** (gap documentado no assert) |
| Compatibilidade configs antigas | **Passa** — ausência da chave = comportamento atual |
| Implementação PINPAD / TELA / persistência / UNKNOWN | **5× `it.todo`** — aguarda TL |

**Execução:** `node --test tests/tef/destaxa-pix10-local-exibicao-qr-diagnostico.test.js` → **6 pass / 0 fail / 5 todo**.

**Não** altera parser de produção; **não** inicia PIX real.

---

## 8. Plano da sprint de implementação (após aprovação TL)

1. **Contrato Destaxa** — confirmar se Client sempre pinta QR no PinPad; se há conf para silenciar PinPad; formato oficial `mensagem`/`tipo` vs `QRCODE;`.
2. **Persistência** — adicionar `pix_qr_local_exibicao` em `tef_configuracao` (ou JSON Avançadas, decisão TL) + mapear API; default `PINPAD`; inválido → `PINPAD`.
3. **UI** — campo na Configuração TEF (Operações) + label clara.
4. **Runtime** — ler preferência no ciclo de continuidade; `TELA_COMPUTADOR` → `exibirQrPix` + ack; `PINPAD` → ack sem canvas (ou skip UI) **sem** mudar permit/TX.
5. **Parser** — só se Destaxa confirmar formato `QRCODE;` (sprint separada/aprovada).
6. **Testes** — ativar `it.todo` desta pasta; regressão PIX-TEF-01; sem cobrança em CI.
7. **Homologação** — 1 tentativa PINPAD + 1 TELA_COMPUTADOR em ambiente real (PO), com gate/allowlist conforme política vigente.

---

## Critério de aceite (diagnóstico)

| Item | Status |
| --- | --- |
| Duas opções podem ser **oferecidas na UI/config** sem quebrar o fluxo financeiro atual | **Sim** — preferência só de UX/ack; TX/permit inalterados no desenho |
| Limitação Client Destaxa esclarecida | **Sim** — CDS controla exibição PDV; **não** comprovou controle exclusivo do PinPad |
| Sem implementação de modal/parser/produção nesta sprint | **Sim** |
| Aguardar Tech Lead | **Sim** |

---

## Resumo executivo

1. Config TEF vive em **SQLite `tef_*`**; Avançadas em **JSON**.
2. Propor `pixQrLocalExibicao` = `PINPAD` (default) \| `TELA_COMPUTADOR`.
3. Hoje o PDV **já sabe** mostrar QR na tela; falta preferência persistente e política de UI.
4. **Não presumir** que checkbox CDS desliga QR no PinPad — validar com Destaxa.
5. Implementação **bloqueada** até aprovação do Tech Lead.
