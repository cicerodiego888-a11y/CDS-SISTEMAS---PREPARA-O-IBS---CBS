# Solicitação técnica Destaxa/ACB — Operação EST (estorno)

**Projeto:** CDS Sistemas  
**DLL / pacote local:** Destaxa **1.83**  
**Data:** 2026-12-01  
**Sprint:** TEF-24  
**Canal indicado (pacote):** WhatsApp 0800 123 6398, opção 5 — Integração  
**CNPJ:** [PREENCHER PELA EMPRESA — não inventar]

**Uso:** texto pronto para envio. Esta sprint **não** transmitiu a mensagem nem executou EST.

---

## Mensagem

Prezados,

Somos a automação comercial CDS Sistemas, em integração Background/DLL Destaxa 1.83 (ambiente LojaACB / terminal TACB0120).

Precisamos de **confirmação escrita** do contrato oficial da operação **`EST` (Estorno de transação / PaymentReversal)** antes de habilitar qualquer execução real. **Não** pedimos execução de estorno neste contato.

No material local 1.83, os exemplos C/C#/Java e o `Documento DESTAXA.rtf` (seções 4 e 5) usam `transacao_data`, `transacao_nsu` e `transacao_valor`. A tabela normativa de entrada de `docs/06` **não** lista esses campos. Há **três formatos** de data nos exemplos. Isso impede implementação segura.

### Perguntas objetivas

1. A operação `EST` recebe `transacao_data`, `transacao_nsu` e `transacao_valor` diretamente em `iniciaTransacaoDestaxa`?
2. Esses três campos são **oficialmente** aceitos como entrada (não só exemplos)?
3. Qual é o **formato único** de `transacao_data`: `yyyy-MM-dd`, `dd/MM/yy` ou `dd/MM/yyyy`?
4. O formato varia por versão da DLL, do Client ou por configuração?
5. A coleta via retorno `99` é **obrigatória** ou **alternativa** a enviar os campos na entrada?
6. O fluxo do RTF §§4–5 vale para **cartão e PIX**?
7. Quais códigos de `resultado` (e sequência com `continua` / `finaliza(0)`) confirmam definitivamente:
   - estorno confirmado;
   - estorno recusado;
   - transação original não localizada;
   - estorno já realizado;
   - timeout / resultado desconhecido?
8. Existe API/consulta oficial de recuperação quando o retorno é `08` / `F1` após pedido de EST?
9. Há regra de **janela temporal**, **valor parcial** e **idempotência** documentada?
10. `transacao_autorizacao` (código de autorização) deve ser enviada na entrada EST, ou apenas NSU+data+valor?
11. Existe regra adicional de estabelecimento / loja / terminal para EST?

Pedimos um **exemplo oficial completo** de EST (entrada, sequência de chamadas, retornos e comprovantes), preferencialmente no mesmo formato dos exemplos do pacote 1.83.

Não trataremos `finalizaTransacaoDestaxa(9)` como estorno comercial: para o CDS essa chamada aborta a transação corrente.

Agradecemos resposta por escrito, com referência ao documento/versão oficial.

Atenciosamente,  
CDS Sistemas
