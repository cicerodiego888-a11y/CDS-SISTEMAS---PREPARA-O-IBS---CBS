# DESTAXA-PIX-01 — Preparação para teste controlado (PIX DLL 1.83)

**Data:** 2026-12-06  
**Tipo:** preparação somente leitura  
**Parecer:** **BLOCKED**  
**Cobrança:** **não liberada** nesta etapa

Nenhuma cobrança, PIX, débito, crédito, NativeHost, DLL ou PinPad foi iniciado. Banco oficial e configurações não foram alterados. WIP CDS-STARTUP não foi tocado.

---

## 1. Veredito

| Campo | Valor |
| --- | --- |
| Estado | **BLOCKED** |
| Motivo principal | Contrato PIX DLL **D-06 ABERTO** + lista real só `CRT` + ausência de liberação PO explícita para PIX Destaxa |
| Pode iniciar cobrança automaticamente? | **Não** |

---

## 2. Dependências comprovadas

| # | Dependência | Situação | Evidência |
| ---: | --- | --- | --- |
| 1 | Native Host / bootstrap de segurança | **PARCIAL / OK código** | Recovery 01C **APROVADA**: ops externas inconclusivas entram em `blockedIdentities`; `TX_START` recusado se mapa bloqueado (`DestaxaNativeHost._autorizarOperacaoTransacional`). Runtime **não** inspecionado nesta etapa (proibido iniciar Host). |
| 2 | Slots / leases / permits PIX | **NÃO CONFIRMADO AO VIVO** | Ledger TEF-28 / slot `TEF27-PIX`: última evidência versionada em `SPRINT-TEF-60` (2026-12-02) — slot `AGUARDANDO_VINCULO`, permit PAGAMENTO **revogado** (`REVOGADO_PRE_TX`), **sem** permit novo emitido. Estado atual em disco **não** relido (sem abrir banco / sem executar liberação). |
| 3 | Client Destaxa (V$Pague) | **PARCIAL** | Diretório `C:\VBI\V$Pague\Client` **existe** (check readonly). Processo Client / INIT_CLIENT da sessão atual **não** validados (proibido INIT / Host). |
| 4 | Arquivo `.conf` | **AUSENTE / BLOQUEADO** | Check readonly `C:\VBI\V$Pague`: diretório existe (`Client`, `icons_d`); contagem `*.conf` recursiva = **0**. Capacidade `arquivo_conf_validado` em `destaxaEvidenciasOperacionais.js` não pode ser satisfeita neste estado. |
| 5 | Contrato PIX Destaxa (D-06) | **BLOQUEADO** | `SPRINT-51.71/MATRIZ-PENDENCIAS.md`: D-06 **ABERTO**. Texto pronto em `PENDENCIAS-FORMAIS-DESTAXA.md` §4; envio/protocolo **ausentes** (`SPRINT-51.73/CHECKLIST-PO.md`). |
| 6 | Fluxo QR / 99 / 00 / finalize | **DOCUMENTADO · NÃO HABILITADO** | RTF §3 (via `SPRINT-51.70`): valor na entrada → `99` (QR) → `00` (NSU/vias) → `finaliza(0)`; `transacao_autorizacao` = `txid`. Código: `destaxaCrtCicloOrquestracao.js` trata PIX QR (`pix_qr_ack`, `99` ≠ aprovação). Gate: `OPERACOES_REAIS_PERMITIDAS = ['CRT']` (`destaxaConstantes.js`). PIX só avança com **permit TEF-28 PIX válido** (`validarPermitPixTef28`); senão `DESTAXA_OPERACAO_NAO_PERMITIDA`. |
| 7 | Timeout / recuperação | **CÓDIGO PRESENTE · SEM PROVA OPERACIONAL PIX** | Timeout → `UNKNOWN`, sem retry de `TX_START`; continuidade QR exige ack PDV. Recovery externa + bootstrap 01C bloqueiam nova autorização se pendência inconclusiva. Procedimento seguro: **parar**, **não retry**, reconciliar/administrar só com autorização PO. |
| 8 | PIX PDV (Sicredi) | **FORA DE ESCOPO** | `POST /pix/criar-cobranca` ≠ operação `PIX` da DLL. Não usar como prova Destaxa. |

---

## 3. Bloqueios que impedem READY

1. **D-06 sem resposta escrita** Destaxa (formato QR, `txid`, timeout pós-QR, estorno PIX).  
2. **`OPERACOES_REAIS_PERMITIDAS` = só `CRT`** — caminho real recusa `PIX` sem permit excepcional TEF-28.  
3. **Sem autorização explícita do PO** para emitir/consumir permit PIX e executar uma cobrança controlada.  
4. **Nenhum `.conf` sob `C:\VBI\V$Pague`** (contagem 0) — pré-requisito de evidências operacionais.  
5. **Pré-check ao vivo incompleto** (Host, bootstrap aplicado, Client UP, PinPad/COM, leases em memória do app) — proibido iniciar Host/DLL nesta etapa.  
6. **Pendências formais D-02…D-09** ainda abertas no pacote 51.73 (estorno PIX / multi também travam testes 07/10 do roteiro).

---

## 4. O que já está pronto no software (sem liberar cobrança)

| Peça | Estado |
| --- | --- |
| Mapeamento `pix_tef` → `OPERACOES.PIX` | Existe |
| Ciclo 99/QR/ack/00/finalize no orquestrador | Existe (documentado) |
| Permit one-shot slot `TEF27-PIX` (TEF-27/28/60) | Infra existe; última liberação pré-TX revogou permit consumido |
| Fail-closed bootstrap com ops externas | 01C APROVADA |
| Distinção PIX DLL × PIX PDV | Documentada (51.70/51.71) |

---

## 5. Procedimento seguro para o teste (quando desbloquear)

**Não executar agora.** Ordem sugerida após READY:

1. PO arquiva resposta **D-06** (e, se for estornar depois, D-02/D-03).  
2. Pré-check readonly: Client UP, `.conf` validado, PinPad, gate OFF ou permit one-shot explícito, bootstrap sem `blockedIdentities` indevidas / recovery limpa.  
3. PO autoriza **uma** cobrança PIX Destaxa (valor/modalidade acordados) e, se necessário, emissão de permit `TEF27-PIX` com frase de confirmação.  
4. Uma única tentativa; operador no fluxo QR.  
5. Se `99` QR: exibir e ack no PDV — **não** tratar 99 como aprovação.  
6. Se `00`: persistir NSU/`txid`/vias **antes** de `finaliza(0)`.  
7. Se timeout / `UNKNOWN`: **parar**, sem segunda cobrança; registrar evidência; recovery/bootstrap devem bloquear nova auth até reconciliação autorizada.  
8. Anexar logs V$Pague, claims bootstrap, ledger slot PIX, vias.

**Proibido no teste controlado:** retry automático, ampliar `OPERACOES_REAIS_PERMITIDAS` sem PO, usar PIX Sicredi como substituto, `finaliza(9)` como “estorno PIX”.

---

## 6. Próxima ação (sem liberar cobrança)

| Prioridade | Ação | Responsável |
| --- | --- | --- |
| 1 | Enviar `PENDENCIAS-FORMAIS-DESTAXA.md` e arquivar protocolo (foco D-06) | Product Owner |
| 2 | Com D-06 respondido: pré-check ao vivo readonly (Client, `.conf`, Host, slots) | Operação / sprint autorizada |
| 3 | Só então: decisão PO **READY → executar 1 PIX** ou permanecer BLOCKED | Product Owner |

---

## 7. Referências

- `docs/homologacao/tef/SPRINT-51.70/RELATORIO.md` — contrato PIX RTF × CDS  
- `docs/homologacao/tef/SPRINT-51.71/PENDENCIAS-FORMAIS-DESTAXA.md` — D-06  
- `docs/homologacao/tef/SPRINT-51.72/MATRIZ-PRONTIDAO.md` — teste 05 bloqueado  
- `docs/homologacao/tef/SPRINT-51.73/CHECKLIST-PO.md`  
- `docs/homologacao/tef/SPRINT-TEF-60/RELATORIO.md` — última liberação slot PIX pré-TX  
- `backend/services/tef/destaxa/destaxaConstantes.js` — `OPERACOES_REAIS_PERMITIDAS`  
- `backend/services/tef/destaxa/destaxaCrtCicloOrquestracao.js` — gate PIX + QR 99  
