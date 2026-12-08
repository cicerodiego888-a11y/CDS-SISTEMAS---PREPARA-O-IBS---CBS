# DESTAXA-PIX-03 — Validação documental PIX × DLL (Documento DESTAXA)

**Data:** 2026-12-08  
**Tipo:** somente leitura + testes unitários isolados (sem Host/DLL/PinPad/permit/cobrança/estorno)  
**Fontes PO:**  
- `F:\Backu Diego CDS\DLL DESTAXA\Documento DESTAXA.rtf`  
- `F:\Backu Diego CDS\DLL DESTAXA\Biblioteca de Integração Destaxa.docx` (mesmo conteúdo de biblioteca; cruzado)  
**Pacote ao lado:** pasta/zip `1_83-20260831T165940Z-1-001` (binários `libdll-integracao-tef-1.83`)  
**Escopo:** divergências **somente PIX**. CRT / débito / crédito **não** alterados.

Texto extraído do RTF (apoio): `_rtf-plain.txt` nesta pasta.

---

## Veredito

| Campo | Valor |
| --- | --- |
| Alinhamento PIX doc × código | **Alto** no fluxo principal (PIX / 99 QR / continua / 00 / finaliza 0) |
| Divergências PIX relevantes | QR `tipo=TXT;PNG;TXT` / prefixo `QRCODE;`; cancelamento documental EST × `DEVOLUCAO_PIX` CDS |
| Doc prova “é a 1.83”? | **Parcial** — veio no pacote 1.83; o texto **não** declara versão 1.83 |
| Prontidão pré-check 1º PIX | **PARCIAL** — protocolo ok; D-06 formal / permit / PO ainda abertos |
| Código alterado nesta etapa | **Não** |

Teste isolado: `tests/tef/pix-destaxa-fluxo-completo.test.js` — **10/10 pass**.  
**Nota operacional:** ao carregar o adapter nesse teste, o ledger TEF-28 registrou `tef28.sessao.expirada` (`sessao_1ad8df9c…`, `permitsRevogados: 5`). Não foi emissão/consumo de permit PIX; foi efeito colateral de inspeção de sessão. Revalidar ledger antes do pré-check.

---

## 1. Confirmado pelo documento

Fonte: RTF (títulos Destaxa / Biblioteca de Integração) — seções APIs + §3 Digital Pagar + §4/§5 cancelamento + códigos.

| Tema | Texto documental |
| --- | --- |
| Operação | Tabela: `PIX` = “Compra com PIX” |
| Entrada exemplo PIX | `iniciaTransacaoDestaxa` com **operação PIX** e `transacao_valor=10.00` (só valor no exemplo §3) |
| Loop | Enquanto `99`, AC lê `saida`, age, chama `continuaTransacaoDestaxa` |
| QR | Extrair string do QrCode e exibir; exemplo `mensagem=QRCODE;89504E...;tipo=TXT;PNG;TXT` |
| Aprovação | `00` com dados (NSU, comprovantes); `transacao_autorizacao` no PIX = **txid** do PSP recebedor |
| Fechamento | `finalizaTransacaoDestaxa(0)` após evidências/comprovantes |
| `08` | Tempo limite de espera excedido |
| `A0` | Transação(ões) não confirmada(s) corretamente — ver logs |
| `A1` | Há transações não confirmadas — **confirmar ou cancelar antes de novas** |
| Aborto corrente | `finaliza(9)` = cancelamento da corrente (distinto do estorno §4/§5) |
| Cancelamento PIX (exemplo §4) | `iniciaTransacaoDestaxa` com `transacao_data` + `transacao_nsu` + `transacao_valor` → confirmação → mensagem “cancelamento do PIX…” → `00` → `finaliza(0)` (fluxo de **estorno/cancelamento**, mesma família do EST) |

---

## 2. Confirmado pelo código (PIX)

| # | Verificação | Código | Resultado |
| ---: | --- | --- | --- |
| 1 | `pix_tef` → DLL `PIX` | `DestaxaRealAdapter._resolverOperacao` | **OK** |
| 2 | Entrada só `transacao_valor` | `buildPixInput` | **OK** (homologação CDS força R$ 1,00; doc exemplifica 10.00) |
| 3 | QR no `99` + tela | `extrairQrPixDaAcao` / PDV modal + `displayAck` | **OK** com ressalva de formato (abaixo) |
| 4 | `continuaTransacaoDestaxa` em loop | `destaxaCrtCicloOrquestracao` / `continuarPagamento` | **OK**; sem novo `TX_START` |
| 5 | `00` NSU + TXID | mapa `transacao_autorizacao` → txid | **OK** |
| 6 | Persistência antes de `finaliza(0)` | `_persistirEvidenciasRetorno00` + `validarEvidenciasPixParaFinalize` | **OK** (PIX exige NSU **e** TXID) |
| 7 | `08` / `A0` / `A1` | `ehInconclusivo`, `fecharBloqueioA1`, classificação TIMEOUT | **OK** — sem aprovação; `retryAllowed: false` |
| 8 | Pendência / A1 | NativeHost `blockedIdentities` bloqueia novo `TX_START` | **OK** — alinhado à regra A1 do doc |
| 9 | Cancelamento PIX | TEF-28 `DEVOLUCAO_PIX` + `proibeChamarEstDestaxa` | **Divergente do exemplo §4** (ver §3) |
| 10 | Versão 1.83 no texto | — | **Não citada** no corpo do RTF/DOCX |

Débito/crédito/`CRT`: **não inspecionados para mudança**; orquestrador compartilhado citado só para constatar que o ciclo PIX o reutiliza — **nenhuma correção proposta nesta etapa**.

---

## 3. Divergências (somente PIX)

| ID | Documento | Código CDS | Risco | Ação nesta etapa |
| --- | --- | --- | --- | --- |
| D1 | Exemplo QR: `tipo=TXT;PNG;TXT` e prefixo `QRCODE;` na `mensagem` | Parser espera `tipo=TXT` ou `PNG` (split `|`); `mensagem` = payload EMV/base64 | Se a DLL real mandar o literal do exemplo, QR pode não extrair | **Só documentar** — ajuste em `destaxaProtocolo` é compartilhado; exige autorização |
| D2 | Cancelamento PIX §4 via entrada data/NSU/valor (EST) + `finaliza(0)` | Slot PIX: `DEVOLUCAO_PIX` **sem** `OPERACOES.EST` | Estorno PIX real pelo caminho documental **não** está no TEF-28 atual | **Só documentar** — não habilitar EST / não alterar CRT |
| D3 | Exemplo valor `10.00` | Homologação CDS: só `1.00` (100 centavos) | Política CDS, não erro de protocolo | Manter até PO mudar regra |
| D4 | `finaliza(9)` aborta corrente | CDS não trata `9` como estorno comercial | Alinhado à distinção do doc | Nenhuma |

Nenhuma divergência listada autoriza alterar `CRT`, débito, crédito ou orquestrador compartilhado sem PO.

---

## 4. Pendências contratuais

| ID | Pendência | Estado |
| --- | --- | --- |
| D-06 | Confirmação escrita Destaxa de que o contrato RTF/DOCX (QR/txid/timeout/estorno PIX) vale para a **DLL 1.83** em uso | **Ainda necessária** — o PDF/RTF **não** escreve “1.83”; só o pacote PO contém a pasta `1_83` |
| D-02 / D-03 | Formato `transacao_data` e vigência dos campos EST (impacta cancelamento PIX se seguir §4) | **Abertas** |
| Formato QR em campo | Se `mensagem`/`tipo` saem exatamente como no exemplo §3 | Validar no **primeiro** `99` real (pré-check / teste controlado) |
| Permit / PO | Permit `TEF27-PIX` ISSUED + autorização 1× | Fora desta sprint (proibido emitir) |

---

## 5. Checagens 1–10 (resumo)

1. **`pix_tef` → `PIX`:** confirmado.  
2. **Entrada:** alinhada ao exemplo (só valor); valor homologação CDS ≠ exemplo 10.00.  
3. **QR `99`:** implementado; risco D1 de parsing.  
4. **Continua sucessivas:** implementado.  
5. **NSU + `transacao_autorizacao`/txid no `00`:** implementado.  
6. **Persistência antes de `finaliza(0)`:** implementado.  
7. **`08` / `A0` / `A1`:** tratados sem aprovação presumida.  
8. **Pendência:** bloqueio de nova cobrança alinhado a A1.  
9. **Cancelamento PIX doc × `DEVOLUCAO_PIX`:** **divergente** (D2).  
10. **Aplicabilidade 1.83:** pacote sim; texto explícito **não** — D-06 permanece relevante.

---

## 6. Prontidão para o pré-check do primeiro PIX real

| Critério | Estado |
| --- | --- |
| Contrato de pagamento PIX (doc × código) | Suficiente para **pré-check de pagamento** (não de estorno) |
| Confirmação formal 1.83 (D-06) | Pendente |
| Permit TEF-28 PIX + PO | Pendente |
| Estorno PIX | **Não** pronto pelo caminho documental EST; CDS usa outro canal |
| Débito / crédito | Preservados (não tocados) |

**Conclusão:** o documento PO sustenta o fluxo de **cobrança** PIX que o CDS já implementa. O pré-check do primeiro PIX real pode seguir para a etapa operacional **após** D-06/permit/PO; **não** implementar mudanças de código nesta etapa. Qualquer correção do parser QR (D1) ou EST PIX (D2) exige autorização explícita por afetar superfície compartilhada ou política de estorno.

---

## Artefatos

- `RELATORIO.md` (este)  
- `_rtf-plain.txt` (extração do RTF enviado pelo PO)

**Não feito:** NativeHost, DLL, PinPad, permit, gate, cobrança, estorno, commit/push, alteração de CRT/débito/crédito/banco.
