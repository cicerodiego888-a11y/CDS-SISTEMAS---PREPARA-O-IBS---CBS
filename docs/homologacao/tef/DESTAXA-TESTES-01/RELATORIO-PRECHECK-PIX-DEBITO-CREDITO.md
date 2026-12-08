# DESTAXA-TESTES-01 — Pré-check PIX / Débito / Crédito

**Data:** 2026-12-07  
**Tipo:** diagnóstico READ-ONLY  
**DLL alvo:** Destaxa 1.83  
**Parecer geral:** **NENHUMA modalidade PRONTA PARA TESTE** nesta verificação  
**Cobrança / TX / Host / DLL / permits:** **não iniciados, não emitidos, não renovados**

Escopo respeitado: sem transações, sem cobranças/cancelamentos, sem Native Host/DLL/Client iniciados por esta sprint, sem alteração de código/banco/config, sem banco temporário, sem mudança de estado operacional TEF.

---

## 1. Sumário executivo

| Modalidade | Classificação | Bloqueio principal |
| --- | --- | --- |
| **PIX** | **BLOQUEADA** | D-06 aberto + permit PIX revogado/ausente + `OPERACOES_REAIS_PERMITIDAS=['CRT']` + Host não vivo / security block |
| **Débito** | **BLOQUEADA** | Native Host ausente + último `TX_START` = `HOST_SECURITY_OPERATION_BLOCKED` + COM4 `Unknown` + ledger TEF-28 ausente em disco |
| **Crédito** | **BLOQUEADA** | Sem permit TEF-28 crédito ISSUED verificável + gate homologação só débito fora de TEF-28 + zero NSU crédito no repositório + mesmos bloqueios de Host/PinPad |

---

## 2. Checagens transversais (ao vivo + artefatos)

### 2.1 Native Host e bootstrap de segurança

| Item | Estado | Evidência |
| --- | --- | --- |
| Processo Native Host agora | **AUSENTE** | Nenhum processo `NativeHost` / `destaxaNative` listado; CDS/Electron **não** em execução |
| Último ciclo observável | **FALHOU** | `C:\Users\User\AppData\Local\CDS-SISTEMAS\logs\destaxa-nativehost-observability.jsonl` |
| Bootstrap | **FALHOU (histórico)** | `2026-12-05T21:26:07Z` — `HOST_READY` seguido de encerramento: motivo **`bootstrap de segurança falhou`** → estado `CRASHED` |
| Últimas ops nativas | **BLOQUEADAS** | `2026-12-07T01:55:36Z` e `01:58:22Z` — `TX_START` → `ok:false`, `erro":"HOST_SECURITY_OPERATION_BLOCKED"` |
| Runtime READY agora | **NÃO VERIFICÁVEL ao vivo** (Host não está up; proibido iniciar nesta sprint) | — |

### 2.2 Arquivo `.conf` Destaxa

| Item | Estado | Evidência |
| --- | --- | --- |
| Localização | **PRESENTE** | `C:\VBI\V$Pague\Client\V$PagueClient_Destaxa_LojaACB_TACB0139.conf` |
| Tamanho / mtime | 88 754 bytes · **2026-12-07 10:00:04** | `Get-Item` |
| Origem | Recebido do server na ativação do Client | Log: `Novo arquivo de configuração recebido: …conf` / versão `20261207100004` |
| Contagem `*.conf` sob `C:\VBI\V$Pague` | **1** (melhoria vs DESTAXA-PIX-01, que tinha 0) | Check recursivo readonly |
| Porta COM no `.conf` (texto) | **Não extraiu literais COM3/4/5** (arquivo binário/serializado Java) | Scan ISO-8859-1: COM4=0; strings `pinpad`/`PPC`/`TACB0139`/`LojaACB` presentes |

### 2.3 Client V$Pague

| Item | Estado | Evidência |
| --- | --- | --- |
| Diretório | **OK** | `C:\VBI\V$Pague\Client` |
| Processo | **EM EXECUÇÃO** | `VSPagueClient.exe` PID **5676**, start **2026-12-07 09:59:59** |
| Rede Destaxa | **Conectou / terminal ativado** | Log `vspague-client.log`: SSL `app-partner.destaxa.cloud:60410`, `Terminal ativado`, server **5.3.2**, modo **Background** |
| INIT_CLIENT via CDS/DLL | **NÃO VERIFICADO** (proibido acionar Host/DLL) | — |

### 2.4 PinPad Gertec / COM4

| Item | Estado | Evidência |
| --- | --- | --- |
| Hardware PnP | Gertec **PPC-920/930** CDC USB-Serial | `Win32_SerialPort` / `Get-PnpDevice` |
| **COM4** | **Unknown** | `PPC-920/930 … (COM4)` Status=`Unknown` |
| **COM5** | **OK** | Mesmo VID/PID família; Status=`OK` |
| COM3 | Unknown | Mesmo tipo |
| Comunicação COM4 efetivamente testada | **NÃO** (proibido falar com PinPad) | — |
| Conclusão PinPad | **NÃO VERIFICÁVEL / risco de porta errada** | Homologações antigas citavam COM4; hoje o único port **OK** é **COM5** |

### 2.5 Slots / leases / permits (TEF-28)

| Item | Estado | Evidência |
| --- | --- | --- |
| Ledger padrão | **AUSENTE em disco agora** | `…\Local\CDS-SISTEMAS\tef\destaxa-homologacao-tef28.json` → `Test-Path = False`; pasta `tef` sem arquivo listável |
| Última evidência versionada | **2026-12-02 TEF-60** | `docs/homologacao/tef/SPRINT-TEF-60/EXEC-LIBERACAO-PIX-PRE-TX.json` |
| PIX (TEF-60) | Slot `AGUARDANDO_VINCULO`; permit PAGAMENTO **BLOQUEADO** `REVOGADO_PRE_TX`; **sem** permit novo | JSON TEF-60 |
| Débito (TEF-60) | `AGUARDANDO_VINCULO`; permit PAGAMENTO **ISSUED** (`permit_f0a6450a…`) — **estado de 02/12, não reconfirmado** | JSON TEF-60 |
| Crédito (TEF-60) | `PAGAMENTO_EM_CURSO`; venda **102**; permit **CONSUMED** | JSON TEF-60 |
| Lease TEF-60 | `LEASE_NAO_ENCONTRADO` (`lease_48c74c…`) | JSON TEF-60 |
| Eventos posteriores | Sessões/testes 05–06/12 no observability (ex.: venda 9101 PIX) | jsonl — **não** substituem ledger atual |
| Estado operacional **atual** dos slots | **NÃO VERIFICÁVEL** | Ledger ausente; banco oficial **não** aberto nesta sprint |

### 2.6 Pendências externas e recovery

| Item | Estado | Evidência |
| --- | --- | --- |
| D-02…D-09 | **ABERTOS** | `SPRINT-51.71/PENDENCIAS-FORMAIS-DESTAXA.md`; `SPRINT-51.73/CHECKLIST-PO.md` (envio/protocolo/CNPJ ausentes) |
| D-06 (PIX DLL) | **ABERTO** | Mesmo pacote §4 |
| Recovery / security path | Código fail-closed presente; **runtime recente bloqueou TX_START** | `HOST_SECURITY_OPERATION_BLOCKED` (07/12 ~01:55–01:58Z) |
| Bootstrap fail-closed (01C) | Aprovado em sprint anterior (código) | DESTAXA-PIX-01 / recovery 01C |

### 2.7 `OPERACOES_REAIS_PERMITIDAS`

```text
backend/services/tef/destaxa/destaxaConstantes.js
OPERACOES_REAIS_PERMITIDAS = Object.freeze(['CRT']);
```

| Implicação | Detalhe |
| --- | --- |
| CRT (débito/crédito via operação CRT) | Só entra com lista `CRT` **e** regras TEF-28 / homologação débito |
| PIX | **Exige permit TEF-28 tipado PIX ISSUED**; permit CRT **não** serve (`DestaxaRealAdapter`) |
| Valor real homologação | **R$ 1,00** (`VALOR_HOMOLOGACAO_CENTAVOS`) |
| Crédito sem TEF-28 | Bloqueado pela política `destaxaHomologacaoDebitoPolitica` (só `cartao_debito`/`debito`) quando não há permit/sessão TEF-28 |

### 2.8 Evidências anteriores (NSU / auth / vias)

| Modalidade | NSU / auth | Venda / TEF | Vias | Situação |
| --- | --- | --- | --- | --- |
| Débito | **2338** / auth **211139** | venda 66 / TEF 3 | texto 1ª/2ª via em JSON (1057); **sem** PDF/PNG | PARCIAL — `SEGUNDA-TENTATIVA`, `SPRINT-51.47`, `51.50` |
| Débito | **2348** / auth **211139** | venda 67 / TEF 4 | texto em diag; **sem** PDF/PNG | PARCIAL — `SPRINT-51.53` |
| Débito | 2349+ (cota 5) | — | — | **AUSENTE** |
| Crédito | — | — | — | **AUSENTE** no repositório (`MATRIZ-EVIDENCIAS` / 51.72) |
| PIX Destaxa DLL | — | tentativa TEF-19/venda 105 **pré-TX**, sem NSU/TXID | — | **Sem sucesso** — TEF-60 |

---

## 3. Relatório por modalidade

### 3.1 PIX — **BLOQUEADA**

| Critério | Resultado |
| --- | --- |
| Classificação | **BLOQUEADA** |
| Pode homologar agora? | **Não** |

**Bloqueios (com evidência):**

1. **D-06 sem resposta escrita Destaxa** — `PENDENCIAS-FORMAIS-DESTAXA.md` §4; checklist 51.73.  
2. **Lista real só `CRT`** + PIX exige permit TEF-28 PIX ISSUED — `destaxaConstantes.js`, `DestaxaRealAdapter.js`.  
3. **Permit PIX revogado / sem reemissão** (última evidência TEF-60) — `EXEC-LIBERACAO-PIX-PRE-TX.json`.  
4. **Ledger TEF-28 ausente agora** — impossível confirmar permit ISSUED vivo.  
5. **Native Host não está em execução**; últimos `TX_START` com `HOST_SECURITY_OPERATION_BLOCKED`.  
6. **Sem autorização PO** para emitir permit / executar 1 PIX.

**O que melhorou desde PIX-01:** `.conf` **existe** e Client **está UP** com terminal ativado.

---

### 3.2 Débito — **BLOQUEADA**

| Critério | Resultado |
| --- | --- |
| Classificação | **BLOQUEADA** |
| Pode homologar agora? | **Não** (caminho software parcialmente conhecido; ambiente ao vivo não seguro) |

**Bloqueios (com evidência):**

1. **Native Host ausente** + histórico recente de **bootstrap falho** e **`HOST_SECURITY_OPERATION_BLOCKED`** em `TX_START`.  
2. **COM4 = Unknown**; único port Gertec **OK = COM5** — comunicação COM4 **não** comprovada.  
3. **Ledger TEF-28 ausente** — permit débito ISSUED do TEF-60 (**02/12**) **não revalidável** hoje.  
4. CDS/Electron **não** rodando — leases em memória **NÃO VERIFICÁVEIS**.  
5. Cota roteiro (5 CRT / valores distintos / vias impressas) ainda **incompleta** — `MATRIZ-EVIDENCIAS` 51.73.  
6. Sem autorização explícita do PO para nova cobrança.

**Pontos a favor (não bastam para PRONTA):** Client UP + `.conf` presente; operação `CRT` na allowlist; evidências históricas NSU **2338** e **2348**.

---

### 3.3 Crédito — **BLOQUEADA**

| Critério | Resultado |
| --- | --- |
| Classificação | **BLOQUEADA** |
| Pode homologar agora? | **Não** |

**Bloqueios (com evidência):**

1. **Sem evidência de NSU/autorização/crédito** no repositório — matriz 51.72/51.73 (teste 03 localizada = 0).  
2. Fora de TEF-28, homologação real **só débito** — `destaxaHomologacaoDebitoPolitica.js` + `DestaxaRealAdapter`.  
3. Último snapshot TEF-60: slot crédito **`PAGAMENTO_EM_CURSO`**, permit **CONSUMED**, venda **102** — estado **não** “livre para novo teste”; ledger atual **ausente**.  
4. Mesmos bloqueios de **Host / security / PinPad COM4**.  
5. Sem permit TEF-28 crédito ISSUED verificável nem autorização PO.

---

## 4. O que NÃO foi feito (conforme restrições)

- Nenhuma transação, cobrança, cancelamento, EST ou finalize.  
- Nenhum permit emitido/liberado/renovado.  
- Native Host, DLL e Client **não** iniciados por esta sprint (Client já estava UP).  
- Código, banco oficial e configs **intocados**.  
- Sem banco temporário.

---

## 5. Próxima ação (aguardar PO)

| Prioridade | Ação | Responsável |
| ---: | --- | --- |
| 1 | Decidir se envia/arquiva D-02…D-09 (foco D-06 se o alvo for PIX) | PO |
| 2 | Autorizar (ou não) sprint de **pré-check ao vivo** com Host/bootstrap/COM — ainda sem cobrança | PO |
| 3 | Só então: emitir permits TEF-28 necessários + **uma** modalidade autorizada | PO + operação |
| 4 | Confirmar porta PinPad (**COM4 vs COM5**) na config Destaxa antes de qualquer CRT/PIX | Operação (após autorização) |

**Parar após este diagnóstico. Aguardar autorização do Product Owner.**

---

## 6. Referências

- `docs/homologacao/tef/DESTAXA-PIX-01/RELATORIO-PREPARACAO.md`  
- `docs/homologacao/tef/SPRINT-TEF-60/RELATORIO.md` + `EXEC-LIBERACAO-PIX-PRE-TX.json`  
- `docs/homologacao/tef/SPRINT-51.71/PENDENCIAS-FORMAIS-DESTAXA.md`  
- `docs/homologacao/tef/SPRINT-51.72/MATRIZ-PRONTIDAO.md`  
- `docs/homologacao/tef/SPRINT-51.73/CHECKLIST-PO.md` + `MATRIZ-EVIDENCIAS.md`  
- `backend/services/tef/destaxa/destaxaConstantes.js`  
- `backend/services/tef/adapters/DestaxaRealAdapter.js`  
- Log: `%LOCALAPPDATA%\CDS-SISTEMAS\logs\destaxa-nativehost-observability.jsonl`  
- Client: `C:\VBI\V$Pague\Client\` + `.conf` citado acima  
