# VISUAL-01 — Entrega visual do recebimento sequencial

## Resultado

**COR-01:** reprodução visual fiel da segunda imagem aprovada. Evidências capturadas diretamente por BrowserWindow Electron em 1280×820.

**Correção de carregamento real:** os scripts CSS/JS da visualização agora usam versão `visual-cor01`, evitando que uma versão antiga permaneça em cache. O botão `VISUALIZAR NOVO RECEBIMENTO` chama o componente aprovado e não reutiliza o modal legado.

Visual ajustado para a referência anexada:

- painel azul escuro à esquerda;
- cartões brancos com ícones verdes/azuis/laranja/roxo à direita;
- valor total e valor em aberto no painel esquerdo;
- pagamentos realizados em lista compacta;
- barra verde de recebimento;
- botão vermelho Cancelar na base direita.

Implementada a visualização demonstrativa acessível pelo PDV, independentemente da feature flag de produção.

## Caminho no PDV

Abra o pagamento do balcão e selecione:

**VISUALIZAR NOVO RECEBIMENTO**

A opção aparece no modal legado e no modal sequencial.

## Dados demonstrativos

- total da venda: R$ 150,00;
- valor recebido inicial: R$ 50,00;
- valor em aberto: R$ 100,00;
- formas disponíveis: Dinheiro, PIX, Débito, Crédito e A Prazo;
- operações podem ser confirmadas, recusadas ou removidas;
- reinicialização restaura R$ 50,00 recebidos.

## Evidências visuais

- [VISUAL-01-ABERTA.png](./VISUAL-01-ABERTA.png)
- [VISUAL-01-DEMONSTRADOR.png](./VISUAL-01-DEMONSTRADOR.png)
- [VISUAL-01-PAGAMENTOS.png](./VISUAL-01-PAGAMENTOS.png)
- [VISUAL-01-COR-01-EVIDENCIA.png](./VISUAL-01-COR-01-EVIDENCIA.png)
- [VISUAL-01-COR-01-PAGAMENTOS.png](./VISUAL-01-COR-01-PAGAMENTOS.png)

As capturas foram obtidas no preview local do Electron/Chromium, sem banco ou serviço financeiro.

## Arquivos alterados

- `frontend/pdv/js/pdvRecebimentoSequencialDemo.js`
- `frontend/pdv/js/pdv.js`
- `frontend/pdv/js/pdvRecebimentoSequencialUi.js`
- `frontend/pdv/index.html`
- `frontend/css/pdv.css`
- `docs/auditorias/TEF-PAGAMENTO-SEQUENCIAL-02/SEQ-02-S1-PREVIEW.html`
- `tests/pdv/visual-01-pagamento-sequencial.test.js`

## Testes

Comando:

```powershell
node --test --test-concurrency=1 `
  tests/pdv/visual-01-pagamento-sequencial.test.js `
  tests/pdv/seq-02-s1-pagamento-sequencial.test.js `
  tests/pdv/seq-02-s2-pagamento-eletronico-parcial.test.js `
  tests/pdv/seq-02-s2-cor-01.test.js
```

Resultado:

- 67 testes aprovados;
- 0 falhas;
- 0 cancelados.

O teste VISUAL-01 cobre estado inicial, atualização de recebido/saldo, remoção, confirmação/recusa e ausência de chamadas financeiras.

## Validação visual

- Preview abriu no Electron isolado com o título `SEQ-02-S1 — Preview Recebimento Sequencial`.
- Preview aberto no navegador mostrou R$ 150,00, R$ 50,00 e R$ 100,00.
- O demonstrador abriu pelo botão `VISUALIZAR NOVO RECEBIMENTO`.
- Adição de Dinheiro atualizou recebido de R$ 50,00 para R$ 60,00.
- PIX foi confirmado e Débito foi recusado, sem chamadas financeiras.
- Capturas demonstrativas foram gravadas na pasta da auditoria.

## Isolamento

- Não chama adquirente, provedor PIX, TEF, NativeHost ou DLL.
- Não cria venda ou recebimento no banco.
- Não emitirá NFC-e/NF-e.
- Não altera o fluxo legado.
- Feature flag continua fora da ativação automática.
