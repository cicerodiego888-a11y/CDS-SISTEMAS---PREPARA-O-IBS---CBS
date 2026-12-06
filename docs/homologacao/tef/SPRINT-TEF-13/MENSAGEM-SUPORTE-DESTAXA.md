# Consulta formal Destaxa — timeout cloud após leitura de cartão (homologação)

**Natureza:** exclusivamente investigativa  
**Solicitação:** explicar/corrigir ausência de resposta da aplicação em `app-partner.destaxa.cloud:60410` após leitura de cartão no PinPad  
**Não solicitar:** cancelamento, estorno, finalização, captura, retry, nova autorização ou qualquer comando de transação  
**Referência interna CDS:** SPRINT TEF-13 / TEF local id **12** / venda **80**  
**Data da solicitação (preparação):** 2026-12-01  
**Fuso horário dos logs locais:** America/Sao_Paulo (UTC−3)  
**JVM do V$PagueClient:** `-Duser.timezone=America/Recife`

---

## 1. Ambiente

| Campo | Valor |
| --- | --- |
| Ambiente | Homologação Destaxa / PDV Mercantil Fiscal |
| Estabelecimento (conf Client) | LojaACB / terminal TACB0120 (arquivo `V$PagueClient_Destaxa_LojaACB_TACB0120.conf`) |
| V$PagueClient | jar `V$PagueClient.jar` (manifest Spring Boot 2.2.6; string de runtime `V$PagueClient[5.0.0]`) |
| Comando efetivo | `VSPagueClient -Xms64m -Xmx512m -Dfile.encoding=ISO8859-1 -Duser.timezone=America/Recife -jar ... -h app-partner.destaxa.cloud -p 60410 -atv server -tls` |
| DLL AC (CDS) | `libdll-integracao-tef.dll` **1.83 64bit** (Destaxa) |
| Endpoint | `app-partner.destaxa.cloud:60410` (TLS) |
| PinPad | Gertec PPC-930 · COM4 |
| Valor / modalidade | R$ 1,00 · débito (VISA ELECTRON, BIN parcial 496068) |

**Não incluídos:** PAN completo, track, senha, CVV.

---

## 2. Sintoma

1. CRT iniciada; PinPad solicitou cartão; cartão lido com sucesso.  
2. Client exibiu “Processando…”, abriu TLS para `app-partner.destaxa.cloud:60410` e enviou serviço `V&SCommService/Configura Transacao`.  
3. **Não houve** `servico recebido` correspondente.  
4. Após **exatamente ~15004 ms**, o Client registrou `Desconectado do V$PagueServer`.  
5. Seguiu-se “RETIRE O CARTAO”, depois `coletaTransacaoResposta:78` (“Tempo de resposta foi excedido…”) e encerramento com `resposta:078`.  
6. A DLL retornou código **09** à Aplicação Comercial.  
7. A AC **não** enviou `finalizaTransacaoDestaxa(9)`.

---

## 3. Linha temporal (BRT / UTC)

| BRT | UTC | Evento |
| --- | --- | --- |
| 10:29:21 | 13:29:21Z | CRT / TX_START (CDS NativeHost) |
| 10:29:45–49 | 13:29:45–49Z | Vários `TLI` → status **020** display **`TABELA EXPIRADA`** |
| 10:29:50 | 13:29:50Z | Coleta cartão (`transacao_cartao_numero`) |
| 10:29:55–56 | 13:29:55–56Z | Cartão lido (VISA ELECTRON); “Processando…” |
| 10:29:56.496 | 13:29:56.496Z | `enviando servico [V&SCommService/Configura Transacao]` |
| 10:29:56.793 | 13:29:56.793Z | TLS **Connected successfull** (socket #8) |
| 10:30:11.797 | 13:30:11.797Z | **Desconectado** do V$PagueServer 8 (**+15004 ms**) |
| 10:30:11.801 | 13:30:11.801Z | Coleta “RETIRE O CARTAO” |
| 10:30:18.708 | 13:30:18.708Z | `coletaTransacaoResposta:78` / timeout |
| 10:30:19.013 | 13:30:19.013Z | `resposta:078` “Transacao cancelada pelo operador.” |

IDs sanitizados: sessão V$Pague `vspg-id-9ef6b013`; NativeHost `requestId` TX_START `51f74811adb7dad7`; TX_CONTINUE finais `66856769ed882c47` / `d0aed3b8f21361e6`; TEF local id `12`.

---

## 4. Verificações locais já feitas (sem nova transação)

- DNS `app-partner.destaxa.cloud` → `129.148.36.0`
- TCP `:60410` conecta (~73 ms)
- TLS 1.2 OK, certificado `*.destaxa.cloud` válido até 2027-05-14, sem proxy HTTP habilitado
- Relógio Windows: America/Sao_Paulo; JVM Client: America/Recife (offsets atuais iguais UTC−3)

---

## 5. Perguntas objetivas ao suporte Destaxa

1. Qual o **timeout de aplicação** esperado no Server após `Configura Transacao` em homologação? O Client encerrou a sessão em **15,004 s** sem resposta.  
2. A sequência repetida **`TLI` / status 020 / `TABELA EXPIRADA`** indica tabelas EMV do estabelecimento/terminal **TACB0120** expiradas? Qual o **procedimento oficial** de renovação/carga?  
3. O Server rejeitou a sessão por tabela/config inválida, ou houve indisponibilidade do backend de autorização na janela 10:29:56–10:30:11 BRT de 2026-12-01?  
4. A JVM com `-Duser.timezone=America/Recife` (enquanto o SO está em `America/Sao_Paulo`) é a configuração homologada Destaxa para este terminal?  
5. Há log de correlação no Server Destaxa para `vspg-id-9ef6b013` / socket TLS Session `1796131796732` nessa janela?

---

## 6. O que a Aplicação Comercial NÃO fará

- Não reenviar CRT automaticamente  
- Não chamar `finalizaTransacaoDestaxa(9)` para “limpar” timeout  
- Não tratar `09`+`78` como aprovação ou recusa financeira definitiva no CDS (classificado como timeout/UNKNOWN)
