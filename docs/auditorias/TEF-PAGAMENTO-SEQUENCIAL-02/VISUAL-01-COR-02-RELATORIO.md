# VISUAL-01-COR-02 — Substituição visual da seleção sequencial

## Alteração

Quando `pagamento_sequencial_pdv` está ON, a tela de produção agora usa o layout aprovado: painel de resumo azul-marinho à esquerda, cartões de pagamento à direita, ícones, atalhos, lista, progresso e botão Cancelar. A flag OFF continua direcionando para a tela legada.

Os botões mantêm os callbacks existentes (`escolherForma`, `confirmarValor`, `cancelarValor`, `cancelarTela` e `recuperarInconclusivo`). A escolha de cada forma continua delegando às funções já utilizadas pelo fluxo sequencial, sem alterar API, processamento, persistência, confirmação, cancelamento ou regras fiscais. A opção PIX Mercado Pago permanece indisponível e não aparece como cartão selecionável.

CSS e script da UI recebem cache-bust `visual-cor02`.

## Arquivos

- `frontend/pdv/js/pdvRecebimentoSequencialUi.js`
- `frontend/css/pdv.css`
- `frontend/pdv/index.html`
- `tests/pdv/visual-01-pagamento-sequencial.test.js`

## Validação

- `node --test tests\pdv\visual-01-pagamento-sequencial.test.js` — 12 aprovados, 0 falhas.
- `node --test tests\pdv\seq-02-s1-pagamento-sequencial.test.js tests\pdv\seq-02-s2-cor-01.test.js tests\pdv\seq-02-s2-cor-02-protecao-persistente.test.js` — 53 aprovados, 0 falhas.
- `git diff --check` nos arquivos versionados alterados nesta tarefa — aprovado. A checagem global identificou whitespace preexistente em `backend/services/fechamento-fiscal/NfceHistoricoOficialService.js`, fora do escopo e não alterado.

Os testes confirmam valores de exemplo, estrutura e callbacks do HTML produzido, e a preservação do roteamento flag ON/OFF. Não executam um pagamento real.

## Evidência visual Electron

Não foi possível gerar uma captura da tela de produção no Electron nesta execução: não havia janela Electron aberta. Não iniciei o aplicativo para evitar iniciar inadvertidamente serviços/gates TEF; as evidências anteriores `VISUAL-01-COR-01-EVIDENCIA.png` e `VISUAL-01-COR-01-PAGAMENTOS.png` são do demonstrador fictício e não comprovam a tela de produção alterada.

Assim, a captura real e a conferência visual dentro do Electron permanecem pendentes. Não declarar o aceite visual final até essa verificação.

## Restrições

Não foram executados pagamentos, chamadas TEF/PIX, NativeHost/DLL, operações de banco, emissão fiscal, transmissão SEFAZ, nem alterações em MIDP ou S3.
