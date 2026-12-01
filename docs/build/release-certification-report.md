# Release Certification Report — RC4.32.0

## Ambiente

- Versão: 1.0.3
- Commit: d04b7c9
- Build: 2026-11-23T21:04:14.859Z
- Hash app.asar: `46ffa4afddff92c18dba4cae75fce4e4a5758b237d23104788300e0defed7c77`
- Origem: instalador-desatualizado
- Data: 2026-11-25T18:24:55.919Z

## Resultados

✔ Inicialização do ERP
  - DB ok | pacote: instalador-desatualizado | asar: 46ffa4afddff…
✔ Login
  - user=rc4320_1795631095050 perfil=SUPER_ADMIN
✔ Cadastro de Produtos
  - CRUD ok | embalagem CX×12 | codigo=RC4320-1795631091648-P
✔ Compras
  - NF-e …00000064 | status=EM_REVISAO
✔ Financeiro
  - parser financeiro OK | parcela R$500 | registros financeiro=0
✔ Estoque
  - fiscal=6+3 | total=15 UN
✔ MIIP
  - MUC 10×12 → 120 UN (MULTIPLICADOR)
✔ Central Inteligente
  - documento 000064 processado
✔ NFC-e
  - homologação dest.xNome + módulo emissor presente
✔ NF-e
  - autorização cStat=100 | protocolo=123
✔ Relatórios
  - compras=0 fin=0 prod=0
✔ Performance
  - 4.3s | mem 28.9MB | sql=16

## Estatísticas

- Tempo total: 4.3s
- Memória máxima: 28.9 MB
- CPU user: 1516 ms
- Testes/etapas: 12
- Exceções: 0
- Consultas SQL: 16
- Cobertura funcional: 100%

## Status da Release

**APROVADA**
