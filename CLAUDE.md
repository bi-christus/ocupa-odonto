# Ocupa — Controle de ocupação das clínicas de Odontologia

Sistema interno da Universidade Christus para planejar a ocupação das clínicas e
cadeiras, organizar turmas e disciplinas do período letivo e registrar chamados
de manutenção.

**Está em produção e em uso.** `main` publica direto. Leia a seção "Regras de
trabalho" antes de empurrar qualquer coisa.

---

## Topologia

| Peça | Onde |
|---|---|
| Repositório | `github.com/bi-christus/ocupa-odonto`, branch `main` (público) |
| Publish root | `app/` — é o Root Directory configurado na Vercel |
| Função de servidor | `app/api/avisos.js` (`/api/avisos`), a única; região `gru1` em `app/vercel.json` |
| Produção | https://controle-de-clinicas-odonto.vercel.app |
| Vercel | projeto `controle-de-clinicas-odonto`, plano Hobby, conta `setorbiunichristus-4527` |
| Firebase / GCP | projeto `ocupa-odonto` (o mesmo para Auth, Firestore e OAuth) |
| Firestore | banco `(default)`, região `southamerica-east1` (São Paulo), modo produção |

`bi-christus` é uma **conta pessoal** do GitHub (SETOR BI), não uma organização.
Existe um Deploy Hook chamado `deploy-main` para o caso de a Vercel bloquear um
deploy por autoria de commit — o token está no painel, nunca no repositório.

Branch antiga a remover quando der: `feat/lista-de-acessos`.

---

## Arquitetura — o que não pode mudar

**ES5 estrito, sem bundler.** IIFEs penduradas em `window`, dependências
resolvidas pela ordem dos `<script>` em `index.html`. Não existe build step.
Não introduza Vite, webpack, npm scripts nem módulos ES sem conversar antes.
A exceção é `app/api/`, que roda no Node da Vercel e não no navegador: lá a
sintaxe é moderna (CommonJS), mas continua **sem npm e sem `package.json`**.

**SDK Firebase em builds `compat`**, não o modular. O modular pressupõe ESM e
não encaixa no padrão acima.

Ordem dos scripts em produção (é a ordem real, conferida):

```
firebase-app-compat.js
firebase-auth-compat.js
firebase-firestore-compat.js
core.js  config.js  nuvem.js  acesso.js  dados.js  avisos.js  store.js  ui.js
registro.js  manutencao.js  cadeiras.js  impressao.js  painel.js  agora.js
agenda.js  disciplinas.js  relatorios.js  estrutura.js  acessos.js  app.js
```

`avisos.js` vem antes do store, que acompanha as gravações por ele; ele só
procura o `Store` na hora de usar.
`impressao.js` vem antes das views porque Agenda e Relatórios chamam as duas.
`cadeiras.js` (o seletor de cadeiras da reserva, 05/10/2026) também: Agenda e
Ocupação agora chamam `Cadeiras.escolher`.

Também na raiz de `app/`: `privacidade.html` e `termos.html` — páginas estáticas,
sem script algum, exigidas pelo Google. Não as transforme em rota do app.

### Config do Firebase

A `apiKey` é identificador público, não segredo. Quem protege são as Security Rules.

```js
apiKey: "AIzaSyCz_yKNT4grtM2fj8OKEZASqjdDQFwaPhA"
authDomain: "ocupa-odonto.firebaseapp.com"
projectId: "ocupa-odonto"
storageBucket: "ocupa-odonto.firebasestorage.app"
messagingSenderId: "771816455765"
appId: "1:771816455765:web:42339758c221bea6ee1edc"
```

---

## Persistência — cache hidratado

Decisão central, tomada para não reescrever as sete telas:

- No boot, depois do login, **todo o acervo vai para memória**.
- As **leituras do Store continuam síncronas**, servidas desse cache.
- Só as **escritas são assíncronas**, e cada uma **aplica a mudança no cache
  antes de persistir**. Isso é o que permite que os ~40 pontos de chamada nas
  views continuem chamando sem `await`.
- Se a gravação falha, o cache é desfeito e a pessoa é avisada por toast — nunca
  um sucesso que não aconteceu.
- `onSnapshot` ligado em `ocupacoes`, `manutencoes`, `autorizados`,
  `atribuicoes` e `disciplinas` (esta desde 05/10/2026: é nela que mora o
  vínculo do professor). `matriculas` saiu da leitura junto com a turma.

Efeito colateral desejado: perder o acesso durante a sessão derruba a pessoa na
hora, pelo snapshot de `autorizados`.

**Não transforme as leituras em promessas.** O volume é minúsculo (10 clínicas,
202 cadeiras, um semestre) e o custo do refactor seria o app inteiro.

---

## Modelo de dados

| Coleção | Id do documento | Campos |
|---|---|---|
| `config` | `sistema` (doc único) | `versao`, `periodoLetivo`, `semestre{inicio,fim}`, `parametros{faixaMinimaMin, capacidadeSemanalH, bloquearSobreposicao, exigirMotivoManutencao, exigirAprovacaoProfessor, enviarEmails, aberturaPadrao, fechamentoPadrao}` |
| `autorizados` | e-mail em minúsculas | `nome`, `nivel`, `ativo`, `ultimoAcesso` |
| `agrupamentos` | `ag1`–`ag6` | `nome`, `clinicas[]` |
| `agrupamentos` | `ag7`–`ag9` | os três ambientes sem cadeira (29/10/2026), um por agrupamento |
| `clinicas` | `cl1`–`cl13` | `nome`, `agrupamentoId`, `especialidade`, `cadeiras`, `primeiraCadeira`, `abertura`, `fechamento`, `semCadeiras` (só `cl11`–`cl13`) |
| `disciplinas` | auto | `codigo`, `nome`, `nivel` (`graduacao` \| `pos`), `professores[]` (e-mails; desde 05/10/2026) |
| `turmas` | auto | **legado, sem tela desde 05/10/2026** — `disciplinaId`, `codigo`, `professorCoordenadorId`, `periodoLetivo`; lida só para as reservas antigas acharem disciplina e professor |
| `alunos` | auto | **legado, sem tela** — `nome`, `matricula`, `periodo`; lida só para o nome das atribuições antigas |
| `matriculas` | `{turmaId}__{alunoId}` | **não é mais lida** (o vínculo de alunos saiu com a turma) |
| `ocupacoes` | auto | `tipo`, `agrupamentoId`, `escopo`, `inicio`, `fim`, `disciplinaId`, `responsavelId`, `tipoAtividade`, `descricao`, `cor` (id da paleta ou nulo; 30/10/2026), `cadeirasPedidas`, `cadeirasAlocadas[]`, `criadoPor`, `criadoEm`, `editadoPor`, `editadoEm`, `excecoes[]` (`data`, `motivo`, `registradoPor`, `registradoEm`, e `alteradaPara` quando o encontro foi alterado; 30/11/2026), `excluidaEm`, `excluidaPor`, `motivoExclusao` · recorrente: `dias[]`, `vigenciaInicio`, `vigenciaFim`, `periodoLetivo`, `encerradaEm` · pontual: `data`, `situacao`, `motivoRecusa`, `decididoPor`, `decididoEm`, `origemRecorrenciaId` e `dataOriginal` (só no encontro alterado; 30/11/2026) · **legado**: `turmaId` e `observacao` (antes de 05/10/2026), `titulo` (antes de 17/09/2026), `cadeiras` (antes de 17/09/2026, ignorado) |
| `manutencoes` | auto | `protocolo`, `clinicaId`, `cadeira`, `categoria`, `criticidade`, `motivo`, `abertoPor`, `abertoEm`, `previsaoRetorno`, `status`, `fechadoPor`, `fechadoEm`, `laudo`, `impacto{}` |
| `atribuicoes` | auto | `chave`, `clinicaId`, `cadeira`, `nome`, `alunoId` (nulo nos registros novos), `data`, `registradoPor`, `registradoEm` — desde 05/10/2026 é só o NOME anotado na cadeira |
| `indices` | `ag1`–`ag6` | `agrupamentoId`, `itens[]` — cada item com `cadeiras[]` (ou `null`/ausente = integral) |

**Não existe coleção `cadeiras`.** Cadeira é derivada de `primeiraCadeira` +
`cadeiras` da clínica. O estado de uma cadeira vive em `manutencoes` e
`atribuicoes`.

### Reserva por QUANTIDADE de cadeiras (05/10/2026)

**Reverteu a "reserva integral" de 17/09/2026.** A reserva diz QUANTAS
cadeiras usa (`cadeirasPedidas`, obrigatório no formulário) e o sistema
escolhe QUAIS (`cadeirasAlocadas`), **da menor para a maior** entre as que
nenhuma outra reserva segura naquele horário — e elas já nascem marcadas
como ocupadas. O resto da clínica continua livre para outras reservas no
mesmo horário até as cadeiras acabarem. Várias reservas dividem a clínica;
o que não pode é dividir a CADEIRA.

**Menos nas pré-clínicas, que são reservadas INTEIRAS** (pedido da
coordenação, 05/11/2026: "como uma sala só"). Cada uma — a maior (70) e a
menor (20) — continua individual, mas não se reserva parte dela.
`S.escopoInteiro(ag, esc)` reconhece o escopo; `quantidadeValida` devolve a
capacidade nele (criar, editar e pedido), `aprovarPedido` sobe para a
capacidade o pedido parcial antigo, e `podeGerirCadeiras` é falso (não há
cadeira de fora para trocar). O formulário mostra "pré-clínica inteira · 70"
no lugar do campo de quantidade. Reservas parciais gravadas antes disso
continuam valendo como foram gravadas, até alguém editá-las.

Três estados de documento (`S.ehIntegral`, `S.quantidadeDe`, `S.cadeirasDe`):

- com `cadeirasAlocadas` — reserva nova ou ajustada: segura aquelas;
- só com `cadeirasPedidas` — **pedido** de professor ainda não aprovado: não
  segura cadeira (como não segura horário); a aprovação escolhe;
- sem nenhum dos dois — reserva **anterior a 05/10/2026**: continua
  INTEGRAL (o escopo inteiro), porque não há como adivinhar quantas ela
  usaria. Deixa de ser integral quando alguém ajusta as cadeiras dela.

`cadeiras` sem sufixo é o nome antigo (antes de 17/09/2026) e segue ignorado —
**não leia `r.cadeiras` do documento cru**; a ocorrência já vem com
`cadeiras` (quantidade), `cadeirasLista` e `integral` resolvidos.

**A alocação é UMA para todas as datas da reserva**: a recorrente usa as
mesmas cadeiras toda semana. Uma cadeira só é livre para ela se estiver livre
em TODAS as datas em que ela cai. Cadeira em manutenção AGORA vai para o fim
da fila de escolha, mas não impede a reserva (a regra de antes já era essa).

**A escolha acontece dentro da transação** (`gravarOcupacaoNaNuvem` →
`alocar`), contra o índice relido: a escolha do cache (`alocarLocal`) entra
como preferência; se alguém tomou uma delas no meio-tempo, a transação
escolhe outras e só recusa quando falta quantidade. O seletor de cadeiras
grava com `fixo`: não troca nada, recusa se uma das escolhidas foi tomada.
`alocar` é a MESMA função no formulário (`S.disponibilidade`, sobre o cache)
e na transação (sobre o índice) — não crie uma segunda cópia da regra.

**`atribuicoes` deixou de medir ocupação.** A cadeira alocada já é a cadeira
ocupada. O que sobrou é o NOME de quem está na cadeira naquele encontro —
anotação opcional do professor (`S.registrarNomeNaCadeira`); use
`S.nomeNaCadeira(atrib)`, que resolve aluno cadastrado (registro antigo), nome
livre ou "sem identificação".

`calcularImpacto`: afetada é a ocupação que TEM a cadeira interditada (precisa
trocá-la). Na reserva integral vale a regra antiga (mais nomes registrados do
que restará de operante) — senão toda interdição marcaria todas as integrais.

**Trocar cadeiras** (item "podendo ser alterado pelo professor responsável"):
`S.alterarCadeiras(id, lista)`, pelo seletor (`Cadeiras.escolher`, na Agenda e
em Ocupação agora) ou pelos atalhos de Ocupação agora (devolver uma cadeira,
pôr uma cadeira livre na reserva). Quem pode: `S.podeGerirCadeiras` —
coordenação, o responsável da reserva e os professores vinculados à
disciplina dela. Com `exigirAprovacaoProfessor` ligado, o professor troca e
devolve, mas **não cresce** a reserva além do aprovado (`S.limiteDeCadeiras`)
— senão pedir 5 e marcar 14 passaria por fora da fila. A troca vale para
todas as datas da reserva.

`bloquearSobreposicao` (Estrutura) agora significa "mesma cadeira em duas
reservas": desligado, a alocação ainda prefere as livres, mas não recusa.

**Métricas**: horas de USO de uma clínica são a união dos intervalos do dia
(`S.horasDeUso`) — somar durações contaria a mesma hora duas vezes. A
ocupação dos relatórios é cadeira·hora sobre a capacidade
(`S.cadeirasHoraPorClinica`). "Cadeiras em uso agora" é a soma das cadeiras
alocadas das ocorrências em andamento.

O store traduz `autorizados.nivel` para `perfil` na hidratação; as views não
sabem da diferença.

### As pré-clínicas — individuais, e clínica não tem mais tamanho fixo

Desde 22/09/2026 existem duas clínicas de laboratório: `cl9` **Pré-clínica
maior** (70 cadeiras) e `cl10` **Pré-clínica menor** (20 cadeiras). São 10
clínicas e 202 cadeiras.

**Cada pré-clínica numera as suas cadeiras do 1** — a maior de 1 a 70, a menor
de 1 a 20, como estão marcadas no laboratório. Elas ficam FORA da numeração
contínua do polo, que segue valendo entre as oito de atendimento (1 a 112),
onde já há manutenção e atribuição gravadas com o número global.

> ⚠️ **O número da cadeira não identifica mais a clínica.** A cadeira 5 existe
> na Clínica 1, na Pré-clínica maior e na menor. Quem procura cadeira por
> número passa a lista onde procurar — `S.clinicaDaCadeira(n, entre)` —, e quem
> exibe local passa a clínica — `S.localCadeira(n, clinica)`.
> `registrarNomeNaCadeira` resolve a clínica dentro do escopo da ocupação, e
> manutenção resolve por `m.clinicaId`, não pela faixa (era o contrário até
> 22/09/2026). Dentro de um AGRUPAMENTO o número continua único, porque duas
> clínicas dele nunca repetem faixa — e é isso que deixa `cadeirasAlocadas` e
> o índice guardarem só o número.

A hidratação ordena as clínicas por agrupamento e depois por
`primeiraCadeira`: só por `primeiraCadeira` três empatavam no 1 e a ordem
passava a depender do que o Firestore devolvesse.

**Cada uma é um agrupamento de UMA clínica só** — `ag5` "Pré-clínica maior" e
`ag6` "Pré-clínica menor" —, e é isso que as faz funcionar individualmente,
diferente das oito de atendimento. A opção "as duas" só é montada onde o
agrupamento tem duas (`cls.length > 1`, em `opcoesEscopo`), então elas nunca
aparecem como reserva conjunta; `primeiroEscopoLivre` e o clique na pista do
dia já eram guardados do mesmo jeito (`i >= cls.length`, `clinicas.length > 1`),
então o formato de agrupamento com uma clínica só não exigiu código novo.
Cada uma tem o próprio `indices/{agrupamentoId}`, então uma não disputa
cadeira com a outra. Desde 05/10/2026 a MESMA pré-clínica também aceita várias
reservas no mesmo horário enquanto houver cadeira — o acervo do harness tem
duas na maior (30 e 20 cadeiras), e uma terceira de 25 é recusada por falta.

Na pista do dia (Agenda e Ocupação agora) o agrupamento de uma clínica só não
repete o nome na linha de baixo: `S.subtituloAgrupamento` devolve vazio quando
o nome da única clínica é o do agrupamento.

**14 cadeiras por clínica deixou de ser invariante.** Quem precisar do tamanho
lê `c.cadeiras`; da faixa, `S.faixaCadeiras`; da capacidade de um escopo,
`S.capacidadeEscopo`. Nada pode voltar a multiplicar por 14 nem escrever 112 —
todas as contas do sistema já eram derivadas, e foi só por isso que as duas
entraram sem tocar em store, agenda, relatórios ou impressão.

Também não existe mais UMA faixa do polo para exibir: o painel de Parâmetros
diz "por clínica", a linha "Polo" dos CSV vai sem faixa, e a coluna do CSV de
manutenção deixou de se chamar "Cadeira (1–112)".

Os números da capa e da tela de provisionamento saem de `Dados.semente()`
(`numerosDaEstrutura`, em `app.js`), e não de literais: eles ficaram presos em
"8 clínicas · 112 cadeiras" até esse dia.

**`S.atualizarClinica` continua sem aceitar `cadeiras`**, e agora por outro
motivo: a numeração é global e contínua, então mudar o tamanho de uma clínica
deslocaria a primeira cadeira de todas as seguintes — e com ela cada
`manutencoes.cadeira` e cada `atribuicoes.cadeira` já gravados, que guardam o
número global. Trocar tamanho exige remapear esses registros; não é campo de
formulário. Clínica nova entra pela semente (provisionamento) ou, num banco já
provisionado, gravando `agrupamentos` e `clinicas` direto — foi assim que as
duas pré-clínicas entraram em produção.

### Ambientes sem cadeira (29/10/2026)

**Lab Radio** (`ag7`/`cl11`), **EPS** (`ag8`/`cl12`) e **S. Situação**
(`ag9`/`cl13`) — nomes curtos desde 30/10/2026 (entraram por extenso:
Laboratório de radiologia, Espaço de promoção da saúde, Sala de situação).
`S.completarEstrutura` troca no banco o nome que ainda for EXATAMENTE o
antigo (`Dados.NOMES_ANTIGOS`); nome editado à mão em Estrutura não é tocado. Cada um é um
agrupamento de um ambiente só, como as pré-clínicas, com `cadeiras: 0` e
`semCadeiras: true` (`S.semCadeiras(c)`, `S.escopoSemCadeiras(ag, esc)`).

- A reserva é do **ambiente inteiro**: o formulário não pede quantidade
  (o campo vira "ambiente inteiro"), o documento grava `cadeirasPedidas` e
  `cadeirasAlocadas` como `null` — o mesmo estado da reserva integral antiga.
- A conferência por cadeira passaria sempre (o escopo não tem cadeira), então
  `gravarOcupacaoNaNuvem` tem um ramo próprio: **qualquer cruzamento de
  horário** com outra reserva do ambiente recusa. `S.disponibilidade` devolve
  `ocupado` e `semCadeiras`; o seletor de clínica mostra "livre"/"ocupado".
- Marcador da agenda: `amb-espaco`, **contorno sem preenchimento** — o único
  dos quatro que não é chapado. Filtro "Outros ambientes".
- Ficam fora de manutenção (que é de cadeira), do "Alterar cadeiras" e da
  ocupação em cadeira·hora dos relatórios (aparece "—"). Em Ocupação agora
  mostram "livre"/"em uso" e a linha do dia, sem grade.
- **Entrada em produção:** `S.completarEstrutura`, chamado por `app.js` no
  login de quem tem `estrutura.editar`, grava só os agrupamentos e clínicas
  da semente que faltam no banco (por id; nada existente é tocado). Professor
  e técnico só os veem depois que um coordenador entrar. Harness:
  `?semambientes=1` simula o banco sem eles.

### Edição de reservas pela coordenação (29/10/2026)

Permissão nova `agenda.editar` (só coordenador — agora são **19**). Botão
"Editar" no detalhe da ocorrência, na aba Recorrências e na lista "Por
disciplina". Abre o mesmo formulário (`Registro.montar(alvo, { editar: doc })`)
preenchido pelos leitores do legado, e grava por `S.editarReserva(id, dados)`.

- Vale para **qualquer data** — passada, em curso, futura, encerrada — e para
  pedido pendente (que continua pedido, sem indexar). Na edição o formulário
  não limita data ao semestre nem a hoje, e não reencaixa o horário gravado.
- Muda lugar, horário, data/dias/vigência, quantidade, disciplina, professor
  e descrição. **Não muda o tipo** (recorrente ↔ pontual), as exceções, o
  encerramento, a situação nem os nomes anotados nas cadeiras.
- Passa pela transação: as cadeiras que a reserva tinha entram como
  preferência (completadas pelas menores livres), e a transação reescolhe se
  alguma foi tomada. Mudou de agrupamento, `Nuvem.gravarOcupacao(...,
  agrupamentoAnterior)` tira a entrada do índice antigo **na mesma
  transação**.
- `cadeirasAlocadas` é zerada antes de alocar: com a lista antiga no
  documento, `quantidadeDe` lia o tamanho velho e pedir 10 numa reserva de 8
  continuava alocando 8.
- Grava `turmaId: null`, `editadoPor`, `editadoEm`.

### Editar UM encontro da recorrência (30/11/2026)

Pedido da Elisa (coordenação): "editar apenas um dia de uma recorrência" — a
aula de segunda que começa mais cedo, sem cancelar e lançar pontual à mão.
Botão **"Editar este encontro"** no detalhe do encontro da recorrência, ao
lado de "Cancelar ocupação" (`agenda.editar`, só coordenação; o professor
ainda não pede alteração de encontro). Abre o mesmo formulário de edição
(`Registro.montar(alvo, { encontro: ocorrência })`), como pontual,
preenchido com a recorrência naquela data (`S.encontroComoReserva`), e grava
por `S.editarEncontro(regraId, data, dados)`. Muda horário, data, lugar,
quantidade, disciplina, professor, tipo, descrição e cor — de um encontro só.

**O desenho: exceção + pontual, na MESMA transação.**

- A recorrência ganha uma exceção naquela data com `alteradaPara` (o id da
  pontual nova). A pontual nova é aprovada, herda o que o formulário não
  mudou e guarda `origemRecorrenciaId` e `dataOriginal`. Assim o encontro
  alterado passa por índice, alocação, agenda, relatórios e folhas como
  qualquer pontual, sem formato novo no índice.
- As duas gravações vão por `N.transacaoOcupacoes(ler, decidir)` — a
  transação de VÁRIAS ocupações que entrou nesse dia: lê índices e
  documentos, o store decide (`decidir` devolve a mensagem do choque ou o
  plano `{ gravar, apagar, indices }`) e tudo é escrito junto. Nunca grave
  a exceção por `set(..., {merge:true})` separado: é o defeito do "Criar
  pulando" (ver "Impressão e PDF"), que já derrubou o sistema. E só marque
  documento que o banco leu: merge em documento que sumiu cria órfão.
- Dentro da transação a recorrência entra JÁ com a exceção (relida do banco),
  senão o encontro novo disputaria cadeira com o encontro que ele substitui.
  As cadeiras da recorrência são a preferência (`escolherComPreferencia`, a
  mesma escolha de `editarReserva`). Faltou cadeira: nada é gravado, nem a
  exceção nem a pontual, e a mensagem começa com "O encontro não foi
  alterado." A conferência da transação é `validarNaTransacao`, que saiu de
  `gravarOcupacaoNaNuvem` para as duas usarem a MESMA regra.
- No formulário, `S.disponibilidade({ alterando: { id, data } })` tira só
  aquela data da recorrência (ela continua disputando as outras, inclusive a
  nova, se o encontro mudar de dia).
- Faixa a mais no formulário (manhã e noite sem a tarde) vira pontual comum,
  como em qualquer edição.

**Na tela.** A ocorrência ganhou `marca` (o que se desenha: `recorrente` ou
`pontual`) além de `origem` (o documento, que decide como cancelar e
editar). O encontro alterado é `origem: 'pontual'`, `marca: 'recorrente'`,
`alterado: true`, `regraId`, `dataOriginal`: aparece como a aula do
semestre (sem o âmbar), com o lápis (`U.icone('alterado')`) e título de
recorrente, conta como recorrente no filtro, no CSV ("Recorrente (encontro
alterado)") e na folha (traço contínuo). **Tela que desenha o tipo de
reserva lê `o.marca`, não `o.origem`.** O detalhe diz "Encontro da
recorrência, alterado só neste dia/nesta semana" e mostra "Era" (a
recorrência naquela data); botões: Cancelar ocupação, Alterar cadeiras,
Desfazer alteração e Editar este encontro (que aí é `editarReserva` da
pontual). Não tem "Excluir reserva".

**O ciclo de vida, decidido assim:**

- **Editar de novo**: é editar a pontual (`editarReserva`); `origemRecorrenciaId`
  e `dataOriginal` ficam.
- **Desfazer** (`S.desfazerAlteracao`, e o "Restaurar" da exceção, que delega
  para ele): apaga a pontual e tira a exceção na mesma transação, reconferindo
  a recorrência com as cadeiras dela (`fixo`). Se alguém reservou as cadeiras
  da recorrência naquela data, nada muda e a mensagem diz por quê. Nunca
  restaure a exceção sozinha: o encontro apareceria duas vezes.
- **Cancelar o encontro alterado**: modal de recorrente (com motivo;
  "Encerrar a recorrência" usa `regraId` e `dataOriginal`). A pontual sai e a
  exceção deixa de ser "alterado" e vira cancelamento comum, com o motivo —
  juntas. Professor responsável também cancela, como sempre.
- **Excluir a recorrência**: os encontros alterados vão juntos para a lixeira,
  na mesma transação e com a MESMA `excluidaEm`. A lixeira lista só a
  recorrência ("com 1 encontro alterado, que volta junto"). **Recuperar** traz
  a recorrência e depois cada encontro, um por vez, pela própria transação
  (sem e-mail à parte); o que não couber fica na lixeira, e o toast diz.
- **Encerrar a recorrência**: os encontros alterados com `dataOriginal` a
  partir do encerramento vão para a lixeira (motivo "Recorrência encerrada a
  partir de …"), recuperáveis um a um. Os anteriores ficam.
- Editar a RECORRÊNCIA não mexe nos encontros alterados (as exceções ficam).
- Contagens: o encontro alterado ativo conta como encontro ("Restantes" da
  aba Recorrências, "Encontros" do CSV de recorrências, que ganhou a coluna
  "Encontros alterados"; "Exceções" ali passou a ser só cancelamento). A aba
  "Por disciplina" conta o encontro uma vez (a recorrência não tem encontro
  naquela data) e lista o documento com a etiqueta "Alterado". No modal de
  exceções cada uma aparece como "alterado" (Ver, Desfazer) ou "cancelado"
  (Restaurar); o botão da linha diz "1 cancelada · 1 alterada".

**E-mail**: evento `encontro` (o item é a pontual nova, sem `data`). O
servidor lê também a recorrência de origem (`carregar` busca
`origemRecorrenciaId`) e confirma as duas pontas: a pontual aponta para
recorrência e data, e a exceção daquela data aponta de volta (`alteradaPara`),
registrada por quem chama, há pouco. O "antes" é a recorrência naquela data
— sem bilhete. Texto: "Encontro alterado", com o de → para. Desfazer avisa
como `restaurada` (o texto passou a ser "voltou a valer como na recorrência",
que serve aos dois casos); cancelar o alterado avisa como `cancelada` com
data.

### Disciplina sem turma (05/10/2026)

**Turma deixou de existir como cadastro.** Saíram o cadastro de turma, o código
de turma e o vínculo de alunos (que era por turma). Disciplina é só
disciplina: `codigo` + `nome` na graduação, `nome` na pós (`nivel: 'pos'`). A
reserva aponta direto para a disciplina (`disciplinaId`) e grava o próprio
`responsavelId` — que a recorrente antes herdava de
`turma.professorCoordenadorId`. **A turma de cada ocupação é escrita no
campo "Descrição/Turma"** do formulário, nos dois modos e nos dois tipos.

**O professor é vinculado às disciplinas por DOIS caminhos, que gravam a
mesma fonte**: na tela ACESSOS (editar a pessoa → lista marcável de
disciplinas, com busca) e, desde 16/11/2026, na tela DISCIPLINAS (Editar a
disciplina ou especialização → lista marcável de professores, com busca), para
quem monta a grade não ir e voltar entre as telas. A linha de cada disciplina
já mostrava os professores vinculados. Elegíveis são os mesmos de Acessos:
professor e coordenação ativos (técnico não responde por disciplina); quem já
está vinculado aparece sempre, mesmo suspenso, para só sair desmarcado.
O controle pede `acessos.editar` — o rótulo da permissão já é "vincular
professores às disciplinas" —, não `disciplinas.editar`; sem ela, o modal só
mostra os nomes. O vínculo mora na DISCIPLINA, em `professores` (lista
de e-mails), e não em `autorizados`: a regra de `disciplinas` já é "escrita só
de coordenador", sem restrição de campo; a de `autorizados` restringe campo,
e um campo novo ali só funcionaria depois de alguém mexer no console.
`S.vincularDisciplinas(email, ids)` grava só as disciplinas que mudaram;
`S.vincularProfessores(disciplinaId, emails)` é o gravador pela disciplina
(lista COMPLETA), e materializa `professores` mesmo sem mudança quando a
disciplina ainda herdava o vínculo das turmas. Na disciplina NOVA ele roda
depois de `salvarDisciplina`, que é quem dá o id.
Professor vê no formulário só as disciplinas dele (+ "Outros" na pontual).

**Legado embutido — nunca leia `disciplinaId`/`responsavelId` cru de um
documento de reserva.** Use `S.disciplinaIdDe`, `S.disciplinaDe`,
`S.responsavelDe`, `S.descricaoDe` e `S.nivelDe`: eles resolvem a reserva
antiga pela turma (disciplina, professor, e a turma escrita na descrição como
"T1 · …"). `S.professoresDaDisciplina` herda o vínculo das turmas enquanto a
disciplina não tiver `professores`. A ocorrência já vem resolvida.

**Limpeza do cadastro** (aba Disciplinas, coordenação, com prévia):
`S.planoDeLimpeza` + `S.executarLimpeza` resolvem de uma vez as três formas em
que a turma ainda vive no banco — (1) reserva antiga apontando para turma
ganha `disciplinaId`, `responsavelId` e a turma na descrição; (2) disciplinas
com a turma no NOME ("Implantodontia T1", "… T2" — era como a pós distinguia
turmas) viram UMA com o nome-base, e as reservas de cada uma passam para ela
com o "T1"/"T2" na descrição (`S.separarTurmaDoNome`); (3) vínculo de
professor herdado vira `professores` gravado. É idempotente (rodar de novo
termina o que faltou) e a coleção `turmas` NÃO é apagada — fica inerte.
**Ainda não foi rodada em produção**: é a coordenação que dispara.

Consequências para quem mexer aqui:

- **Use os seletores.** `S.especializacoes()`, `S.disciplinasDeGraduacao()`,
  `S.disciplinasDoNivel(nivel)`, `S.disciplinasDoProfessor(uid)`.
- **Rotule pelo Store.** `S.rotuloDisciplina` é o NOME nos dois níveis (desde
  22/12/2026, pedido da coordenação: a fila mostrava "Graduação · 55019"); o
  código só entra quando falta o nome. `S.subtituloDisciplina` é o texto de
  apoio: "cód. 55019" na graduação, "Pós-graduação" na pós.
  `S.rotuloDisciplinaLongo` traz código e nome, para seletores, detalhe, CSV e
  e-mails. Título e subtítulo nunca repetem o nome. Montar rótulo na mão
  estoura quando a disciplina foi apagada por fora. Chamado de manutenção
  antigo guarda em `impacto.turmasAfetadas` o título da época, com o código.
- `codigo` da especialização é gerado (`POS-01`, `POS-02`…) só porque o
  documento e as colunas de CSV contam com ele.
- Excluir disciplina (graduação ou pós) com reserva é bloqueado — tire as
  reservas pela Agenda (exclusão reversível). A cascata antiga da pós tirava
  as reservas sem volta.
- Disciplina **sem** `nivel` é da graduação — é o estado de tudo que foi
  gravado antes de 18/09/2026.
- `tipoAtividade` agora é gravado também na recorrente (`graduacao`/`pos`);
  na antiga ele é `aula`, e `S.nivelDe` decide pela disciplina.

### O formulário de ocupação

| Campo | Recorrente | Pontual |
|---|---|---|
| Tipo | Graduação / Pós (filtra a lista) | idem |
| Disciplina / Especialização | obrigatória | obrigatória, com **Outros** |
| Professor coordenador | coordenação escolhe (vinculados primeiro); professor = ele mesmo | idem |
| Clínica + **Cadeiras** | uma linha | **várias linhas** |
| Turnos | **vários** | vários, por linha |
| Descrição/Turma | sim | sim (vale para todas as linhas) |

- **Cadeiras é obrigatório e nasce vazio**; vazio só trava o botão (a dica do
  campo diz "obrigatório"), não vira alerta vermelho no formulário recém-aberto.
  A dica mostra quantas estão livres e quais ficariam ("ficariam as 51–65").
- O seletor de clínica mostra só o NOME da clínica (a especialidade saiu de
  todos os seletores: ao lado do nome ela passava por disciplina) e as
  cadeiras livres no horário de cada linha.
- **Turnos múltiplos**: manhã + tarde dão 07:40–17:20 (início do primeiro,
  término do último). Cada clique liga ou desliga AQUELE turno no cartão
  (`clicarTurno`). **Manhã e noite sem a tarde ficam marcadas no MESMO
  cartão** (09/11/2026): os turnos marcados viram faixas contínuas, cada faixa
  é uma LINHA do formulário (uma ocupação na gravação), e as linhas de um
  cartão compartilham `grupo` — clínica, cadeiras e data valem para o grupo, e
  cada faixa mostra o próprio início/término ("faixa 1", "faixa 2"). Antes a
  noite pulava para um segundo cartão e o primeiro seguia mostrando só a
  manhã; na edição o clique era recusado com "a tarde vai junto". As duas
  coisas se liam como "o sistema exige a tarde". A marcação continua DERIVADA
  do horário (`turnosMarcados` = união das faixas que são turnos inteiros).
- **Na edição, faixa a mais vira reserva nova** (`criarFaixasExtras`): a
  reserva editada fica com a primeira faixa, e cada outra é criada com os
  mesmos dados. Editando PEDIDO pendente, a nova nasce pedido também
  (`criarPontual({ pendente: true })`), na fila, com o mesmo professor.
- **A recorrente também aceita várias linhas** (só por turnos separados; não
  há botão "+"): cada faixa vira uma recorrência com os mesmos dias e
  vigência, gravadas em ordem. As linhas disputam entre si como item virtual
  RECORRENTE (`itemVirtual`). "Criar pulando" só aparece com uma linha.
- **Várias ocupações pontuais num envio** ("+ Adicionar ocupação"): cada linha
  com clínica, cadeiras, data e horário; a nova nasce igual à última. Cada
  linha disputa cadeira com as reservas gravadas E com as linhas anteriores do
  mesmo formulário (entram como itens virtuais em `S.disponibilidade`). Na
  gravação, uma por vez e em ordem — cada uma entra no cache antes da seguinte
  escolher as cadeiras dela. Com aprovação ligada, cada linha vira um pedido.
- `SEM_VINCULO` (`'outros'`) **nunca chega ao Firestore**: vira `null`.
- `C.el` agora seta a PROPRIEDADE `value` de `<textarea>`: o atributo é
  ignorado pelo navegador, e todo redesenho devolvia a descrição em branco na
  tela (com o texto ainda guardado e indo para a gravação sem ninguém ver).

**Disciplina da graduação tem só `codigo` e `nome`** (mais `professores`). `especialidade` é da CLÍNICA e não tem
relação nenhuma com disciplina. O arquivo com mais ocorrências da palavra é
`relatorios.js` — três colunas "Especialidade" em CSV, todas de clínica e
nenhuma delas precisa mudar: nunca faça busca-e-substitui global lá.
Disciplinas criadas antes de 14/09/2026 ainda carregam `especialidade` e
`cargaHoraria` no documento do Firestore. `salvarDisciplina` deixou de enviá-los,
mas como a gravação é `set(..., {merge:true})` isso **não os apaga** — são lixo
inerte, que nada lê. Limpar de verdade exigiria `FieldValue.delete()`.

**`responsavelId` aparece na tela como "Professor coordenador".** O campo guarda
quem responde pela ocupação, e desde 05/10/2026 é gravado nas DUAS formas
(recorrente e pontual): o professor que pede é ele mesmo; a coordenação escolhe,
com os vinculados à disciplina primeiro. Na recorrente antiga ele saía de
`turma.professorCoordenadorId` — por isso `S.responsavelDe`. O rótulo é único
em todas as telas desde 14/09/2026 — não volte a alternar para "Responsável",
e não renomeie o campo, que governa quem pode cancelar (`agenda.js`,
`agora.js`, `painel.js`).
Cuidado: `acesso.js` descreve o perfil Técnico como "Responsável pelas cadeiras"
— ali é adjetivo comum, não este campo.

---

## Aprovação de pedidos

Com `parametros.exigirAprovacaoProfessor` ligado (o padrão — **ausência do
campo também vale como ligado**), ocupação criada por professor nasce
`situacao: 'pendente'`: é pedido, não reserva. A coordenação aprova ou recusa
pela fila no Painel; `agenda.aprovar` é a permissão, só do coordenador. O
próprio autor pode retirar o pedido enquanto ninguém decidiu.

**A coordenação edita o pedido antes de aprovar** (05/11/2026): botão
"Editar" na fila do Painel (só com `agenda.editar`), que abre o formulário de
edição ("Editar pedido") com o aviso de que salvar não aprova. Grava por
`S.editarReserva`, que já mantinha o pedido pendente e fora do índice; a
escolha das cadeiras e a checagem de choque continuam na transação de
`aprovarPedido`.

**Pedido não segura cadeira.** Ele não entra em `indices/{agrupamentoId}`
e só tem `cadeirasPedidas` (a quantidade), então vários professores podem
pedir as mesmas. É a **aprovação** que passa pela transação, ESCOLHE as
cadeiras e pode falhar por falta — e aí a coordenação vê a mensagem. Por isso
o formulário avisa, com todas as letras, que pedir não reserva. Pedido
anterior a 05/10/2026 não tem quantidade e é aprovado como foi pedido: a
clínica inteira.

O filtro que sustenta tudo isso é uma linha em `ocorrenciasDoDia`: pontual com
`situacao` diferente de `'aprovada'` é descartada ali. Como essa função é o
funil único de Agenda, Agora, Painel e relatórios — e a disputa de cadeiras do
formulário (`itensLocais`) lê pelo mesmo seletor `pontuaisAtivas` —, filtrar
ali cobre o sistema inteiro. A fila lê `estado.pontuais` direto, por fora do
funil.

Ocupação gravada antes de 17/09/2026 não tem `situacao`, e `situacaoDe` trata a
ausência como aprovada — o contrário faria a agenda inteira desaparecer da tela
no dia do deploy.

> ⚠️ **Esta barreira é só de interface hoje.** A Security Rule de `ocupacoes`
> ainda permite `professor` gravar direto, então o servidor aceita registro que
> não passou pela fila. Enquanto a regra não for ajustada no console, isto é
> convenção de tela, não controle — o mesmo erro que a tela Acessos já cometeu
> aqui. A regra precisa exigir `situacao == 'pendente'` no `create` de
> professor e proibi-lo de alterar `situacao` no `update`.

---

## Avisos por e-mail ao professor (25/11/2026)

O professor coordenador (`S.responsavelDe`) recebe e-mail quando **outra
pessoa** mexe numa reserva dele: criada em nome dele, pedido aprovado ou
recusado, editada, cadeiras trocadas, um encontro alterado (30/11/2026),
encontro cancelado ou restaurado,
pontual cancelada, recorrência encerrada, reserva excluída ou recuperada.
Trocou de professor na edição, recebem os dois. Quem agiu nunca recebe.

**Desligado por padrão**: `parametros.enviarEmails`, ausência vale desligado.
A chave fica em Estrutura → Parâmetros e é conferida duas vezes — no navegador
(desligado, nenhum pedido sai) e no servidor, que lê do banco. `config` não é
assinado: aba aberta antes de ligar só passa a avisar depois de recarregar.

### Como funciona

- **Navegador** (`js/avisos.js`). `Avisos.gravar(aviso, fn)` embrulha a gravação
  de cada mutação do store (`avisando(...)`). Só depois que a promessa dá certo
  o aviso entra na fila, e a fila vai em um pedido só (700 ms depois da última
  gravação em curso) — é o que junta as linhas do mesmo formulário num e-mail
  por pessoa. Falha de envio vira toast ("Mudança salva, mas o e-mail de aviso
  não saiu"), nunca desfaz nada.
- **Servidor** (`api/avisos.js` → `api/_avisos/`). Confere o ID token, relê a
  reserva pela REST do Firestore **com o token de quem chamou** (as Security
  Rules valem; não há conta de serviço e a função não grava nada), confirma no
  banco que o evento aconteceu (`eventos.js`) e só então monta e envia.
- **O store roda no servidor.** `ocupa.js` carrega `core`, `acesso`, `dados` e
  `store.js` num `window` próprio por pedido, com uma `Nuvem` que só entrega o
  que veio da REST — o truque do harness. Por isso responsável, disciplina,
  cadeiras, legado e permissões saem das MESMAS funções da tela. Consequência:
  `store.js` não pode passar a usar `document` ou `window.*` novo na carga. Os
  arquivos lidos estão em `includeFiles` do `vercel.json`; arquivo novo na
  cadeia entra nos dois lugares.

**O navegador não escolhe destinatário nem texto.** O corpo aceita
`{ evento, id, data?, bilhete? }` e qualquer campo a mais derruba o pedido (400).
Quem recebe vem do banco e precisa ser pessoa ATIVA de `autorizados`. Não
afrouxe isso: a URL é pública e o código também.

**Bilhete** (`bilhete.js`) é o estado ANTERIOR da reserva, lido e assinado pelo
servidor (HMAC, `AVISOS_SEGREDO`) antes da gravação e devolvido pelo navegador
depois. Existe porque cancelar pontual apaga o documento, e editar, trocar
cadeiras e recuperar sobrescrevem o "de → para". Vale por 1 h, só para quem
pediu e para aquela reserva. As telas pedem na abertura do formulário
(`Avisos.preparar`); se não chegou, a gravação espera no máximo 2,5 s e segue
sem e-mail — gravação nunca fica presa ao aviso.

**Mutação nova que o professor precise saber**: embrulhe com `avisando`,
acrescente o evento em `eventos.js` (permissão + confirmação no banco) e o texto
em `mensagem.js`.

### Configuração (painel da Vercel, nunca no repositório)

Duas bastam: `AVISOS_SMTP_USUARIO` e `AVISOS_SMTP_SENHA` (senha de app). As
outras têm padrão (`config.js`): `AVISOS_SMTP_HOST` e `AVISOS_SMTP_PORTA` (Gmail,
465), `AVISOS_REMETENTE` ("Ocupa · não responda" no apelido `+ocupa` da conta),
`AVISOS_RESPONDER_PARA`, `AVISOS_SEGREDO` (derivado da senha de app, e só dela),
`AVISOS_LIMITE_DIA` (150) e `AVISOS_URL`. Mudar variável exige novo deploy.
`GET /api/avisos` diz quais faltam, só pelo nome. Sem elas a função responde 503
e nada é enviado. O remetente é só variável: trocar de conta não mexe no código.
Em Estrutura, a coordenação vê o estado do servidor e o botão **Enviar teste**, que
manda um e-mail só para quem clicou, com o aviso ligado ou desligado.
Não use escopo do Gmail no login — escopo sensível leva o consent screen para a
verificação do Google.

### A conta que envia pode ser de mais de uma ferramenta

A cota diária e as devoluções são da CONTA, e outra ferramenta pode ler a caixa
de entrada dela. Três regras do código existem por isso, e não devem cair:

- **assunto** começa com "Ocupa · " e não leva `[ ] ( ) { }`, e `OS-123` vira
  `OS 123` no e-mail **inteiro** (`limpo`, em `mensagem.js`): resposta e
  devolução citam o corpo;
- **resposta** nunca volta para a caixa que envia: Reply-To na mesma caixa é
  configuração inválida, e sem Reply-To o remetente tem de ser apelido;
- **destinatário** com `ativo === true` e endereço válido, para não gerar
  devolução.

O limite de volume (`limite.js`: por pessoa, por hora e por dia) é por instância
da Vercel, em memória: segura laço e repetição, não é contador exato. Operação em
massa (`executarLimpeza`, `completarEstrutura`, vínculos) não passa por `avisando`
e não envia nada — mantenha assim.

### Testes

`node --test _auditoria/avisos/avisos.teste.js` — token inválido, tentativa de
escolher destinatário, permissão, bilhete adulterado, escape, assunto que outra
ferramenta não confunde, teto do dia, SMTP de mentira com TLS. Precisa do `openssl` no PATH (Git Bash).
`node _auditoria/avisos/servidor.js` + `harness.html?emails=1` na porta 3010 — a
tela inteira falando com a função de verdade; as mensagens ficam em
`/_harness/caixa`, e `/_harness/modo?v=falha|fora|lento` simula defeito.
`node _auditoria/avisos/exemplos.js` — um exemplo de cada e-mail em
`dist/avisos/exemplos.html` (fora do git). **Nenhum destes envia e-mail.**
`node _auditoria/avisos/enviar-teste.js --usuario conta --para quem` — o único que
envia: manda os exemplos marcados como TESTE para UM endereço, e só depois de uma
pessoa digitar a senha de app no próprio terminal. Agente não digita nem lê a senha.

---

## Backup e virada de semestre (10/12/2026)

Em Estrutura, abaixo dos Parâmetros, só para quem tem `estrutura.editar`
(coordenação): **Baixar backup** e **Virar semestre**.

- **Backup** (`Nuvem.lerBackup` → `S.montarBackup`): lê do SERVIDOR, não do
  cache, as coleções de `Nuvem.COLECOES_BACKUP` — as nove do boot mais
  `config`, `matriculas` e `indices`. O SDK web não lista coleções: **coleção
  nova no sistema entra nessa lista, senão fica fora do backup**. Arquivo
  JSON `ocupa-backup-AAAA-MM-DD-HHhMM-semestre-X.json`, com `contagens` e
  `colecoes: { nome: [{ id, dados }] }`. Tipo do Firestore vira objeto com
  `__tipo` (`timestamp` guarda segundos e nanos), reversível.
- **Virada** (`S.planoDeVirada` + `S.executarVirada`): o modal OBRIGA baixar o
  backup primeiro, e a prévia é contada sobre esse mesmo retrato (sai × fica,
  com aviso de encontros por vir se o semestre gravado ainda não acabou).
  Pede início, fim, semestre (sugerido pela data: jan–jun = .1) e a
  confirmação digitada `VIRAR 2027.1`.
- **Sai** (desde 14/12/2026, com a reserva antecipada): a reserva cujo
  ÚLTIMO dia (`vigenciaFim`, ou a véspera do encerramento; a `data` na
  pontual) é anterior ao início do novo semestre — recorrentes, pontuais,
  pedidos, excluídas —, as entradas dela nos `indices/{ag}`
  (`N.tirarDoIndice`, em transação) e as disciplinas que nenhuma reserva
  restante usa (`S.disciplinaIdDe`, com o legado da turma). **Fica** o que
  cai a partir do início novo, com índice e disciplinas; o encontro
  alterado e a recorrência de origem ficam ou saem JUNTOS. E fica o resto:
  acessos, estrutura, parâmetros, manutenções, `atribuicoes` e o legado
  `turmas`/`alunos`/`matriculas`. Nada é copiado. A prévia só aparece
  depois de informado o início do novo semestre, e muda com ele.
- Ordem: confere que o banco não tem reserva/disciplina fora do backup (se
  tem, para sem apagar nada) → apaga as ocupações que saem em lotes de 400 →
  tira-as dos índices → apaga as disciplinas sem reserva → grava
  `periodoLetivo` e `semestre` POR ÚLTIMO. **Idempotente**: cada passo relê o banco; falha no meio mostra a
  etapa e "Tentar de novo" termina o resto. Recusa por permissão é dita como
  Security Rule — não contorne.
- Operação em massa: não passa por `avisando` nem por `persistir`, e não
  envia e-mail.
- Harness: `?faltavirada=N` faz o apagamento das ocupações falhar uma vez
  depois de N documentos.

## Reserva fora do semestre — antecipada (14/12/2026)

Pedido da coordenação (Elisa, barrada ao lançar a recorrência de
25/01–25/06/2027 com o semestre 2026.2 ainda gravado até 25/12): **o fim do
semestre gravado deixou de ser limite**. Recorrente e pontual, no
formulário, no pedido do professor, na edição e no clique ou arraste da
grade (`podeCriarEm`), aceitam de hoje até `S.limiteFuturo()` (hoje + 2
anos, guarda contra ano digitado errado). Data passada segue barrada; a
recorrente ainda pode começar na abertura de um semestre já em curso.

- **Aviso, não bloqueio**: uma linha `muted` na prévia do formulário —
  "Fora do semestre 2026.2 (24/08–25/12/2026) — reserva antecipada." (ou
  "N encontros de M fora…"). Sem alerta, sem confirmação, botão nunca
  desabilitado por isso. Na agenda, só "fora do semestre 2026.2" apagado ao
  lado do título da semana. Helpers: `S.dentroDoSemestre`,
  `S.foraDoSemestre(datas)`, `S.rotuloSemestre`.
- `criarRecorrencia` **não recorta mais a vigência** ao semestre (o corte
  antigo transformaria 2027 em 2026 em silêncio). `periodoLetivo` da
  recorrente é `S.periodoDe(vigenciaInicio)`: o do semestre gravado se
  começa dentro dele, senão o da data (jan–jun = .1); a edição recalcula.
- "Repete até" padrão fora do semestre: o fim do semestre daquela data
  (30/06 ou 31/12), só sugestão.
- **Por disciplina** e a folha dela usam `S.periodoDaDisciplina(id)`: o
  semestre esticado até a última reserva da disciplina (ou começando na
  primeira, se todas são posteriores).
- Disponibilidade, transação e índice nunca dependeram do semestre.
- Contagens "no semestre" (Disciplinas, CSV) continuam sendo só do
  semestre gravado, de propósito.
- Harness: `?semestre=2026-08-24,2026-12-25` grava o semestre de produção.

## Exclusão de reservas — reversível

`agenda.excluir`, só do coordenador. Excluir **não apaga o documento**: grava
`excluidaEm`/`excluidaPor`/`motivoExclusao` e tira a entrada do
`indices/{agrupamentoId}` — `N.desindexarOcupacao` faz as duas coisas na mesma
transação. Nenhuma das duas é dispensável: sem a marca não há o que recuperar;
sem sair do índice a reserva sumiria de todas as telas e continuaria bloqueando
o horário, que é o fantasma que o comentário de `removerOcupacao` já descrevia.

A lixeira é a aba **Excluídas** da Agenda, com contagem no rótulo, e só aparece
para quem pode recuperar. **Recuperar passa pela transação**: se as cadeiras
dela foram tomadas enquanto estava excluída, ela volta com OUTRAS na mesma
quantidade (`valor.realocada` avisa, e o toast diz quais); só falha quando
não sobra a quantidade. Pedido ainda não aprovado volta sem indexar, como
nasceu.

Nem as cadeiras alocadas nem os nomes anotados são limpos na exclusão: é isso
que faz a recuperação devolver a reserva como ela era.

**Restaurar uma exceção** (devolver um encontro cancelado da recorrente)
também passa pela transação desde 05/10/2026, com as cadeiras que a regra já
tem (`fixo`): naquela data alguém pode ter reservado as mesmas cadeiras depois
do cancelamento. Antes a restauração gravava direto, sem conferir nada.

**Use os seletores `S.recorrenciasAtivas()` e `S.pontuaisAtivas()`**, nunca
`estado.recorrencias`/`estado.pontuais` direto numa tela. Os seletores já
descontam excluídas e pedidos não aprovados; eu esqueci esse filtro duas vezes
em telas que liam as coleções cruas, e o sintoma é sutil — reserva excluída
reaparecendo na tela de disciplinas, pedido pendente passando por aula
confirmada.

Distinção que o vocabulário precisa manter:
- **Cancelar ocupação** — tira UM encontro da recorrência (vira exceção, com
  motivo); numa pontual, remove o documento. Professor cancela o que é dele.
- **Encerrar recorrência** — para de hoje em diante, preserva o histórico.
- **Excluir reserva** — tira a reserva inteira da agenda, reversível, só
  coordenação.

`excluirRecorrencia` (apagava de vez, nunca teve botão) foi substituída por
`excluirReserva`, que serve recorrência e pontual.

---

## A grade da semana é proporcional

O bloco de cada ocupação é **posicionado pelo horário de início e dimensionado
pela duração** — `ALTURA_HORA` (46px) é a escala, e o bloco é absoluto dentro
da coluna do dia. Antes ele caía no balde da hora em que começava, todos do
mesmo tamanho: uma reserva de 07:40 às 11:20 parecia durar o mesmo que uma de
duas horas, e a coluna não dizia nada sobre ocupação real da clínica.

- Ocupações que se cruzam no tempo **dividem a largura** entre si
  (`disporEmColunas`), por cacho de sobreposição — um bloco solto no fim do
  dia não fica espremido por causa de dois que se cruzaram de manhã.
- **Da esquerda para a direita, a ordem das clínicas** (30/10/2026): dentro
  do cacho, quem cruza no tempo fica sempre em ordem (Clínica 1, 2, "3 e 4",
  … pré-clínicas, ambientes), pela posição da primeira clínica do escopo em
  `S.estado.clinicas`; a reserva das duas fica entre as duas. Cada bloco vai
  logo à direita do último bloco menor que cruza com ele — pode custar uma
  coluna a mais que o encaixe guloso, e é de propósito.
- **A largura da coluna sai do dia, não de uma fatia igual para todos.**
  `gradeSemana` resolve a disposição dos seis dias ANTES de montar o grid e
  escreve uma trilha por dia: `minmax(15px + pico × 104px, pico fr)`. O piso
  reserva `LARGURA_MIN_CARTAO` (104px) para cada bloco sobreposto mais o
  gutter de clique; o peso em `fr` dá a maior parte da sobra ao dia mais
  cheio. Com seis colunas iguais, cinco ocupações cruzadas numa segunda
  deixavam cada cartão com ~35px — o texto virava uma coluna de letras —
  enquanto os outros cinco dias ficavam vazios ocupando o mesmo espaço
  (relatado em 21/09/2026, com captura de tela).
- **Quando nem os pisos cabem, a grade rola na horizontal.** É por isso que
  `.wk-regua` é `position:sticky;left:0` com fundo opaco: sem isso as horas
  saem de cena junto e o bloco deixa de dizer a que horário pertence. O canto
  do cabeçalho fica preso nos dois eixos (`z-index:5`) para tapar a régua.
  Encolher o cartão para caber tudo na tela seria desfazer o conserto.
- A vista **Dia** (gantt) já era proporcional, no eixo X. Não mudou.
- A folha impressa da semana tem forma própria (gantt por dia) — ver
  "Impressão e PDF". Só a régua de horas é compartilhada.
- A primeira linha do bloco diz quantas cadeiras a reserva toma ("Clínica 1 ·
  8 cad.") — com várias reservas por clínica é o número que distingue uma da
  outra — e a descrição (onde a turma é escrita) vem numa terceira linha.

## Agenda e folhas objetivas (29/10/2026)

O texto de cada bloco (Semana, Dia) e de cada folha impressa diz **a
clínica ocupada, a disciplina que a ocupa e a descrição** — `o.disciplinaRotulo`
(na ocorrência; "Outros · nome" na pontual sem disciplina) e `o.descricao`,
que voltou em 30/10/2026 a pedido da coordenação porque é onde a turma é
escrita. Horário é a posição do bloco/barra; nas tabelas impressas é coluna.
Cadeiras, professor e tipo ficam fora do bloco e do papel: estão na dica
(`dicaDoBloco`), no detalhe e nos **CSV de Relatórios, que continuam completos**.
O "· 2 clínicas" da folha da semana (e a linha da legenda que o explicava)
saiu em 30/10/2026: a reserva das duas já se chama "Clínicas 1 e 2".

Folhas: semana (barra "Clínica · Disciplina"), dia (Horário · Clínica ·
Disciplina), recorrências (Clínica · Disciplina · Dias · Horário), disciplina
(Data · Horário · Clínica).

## Marcadores e filtros da agenda (05/10/2026)

Cada bloco diz, sem texto, o **tipo de ambiente** e o **tipo de reserva**:

- **Ambiente → preenchimento** (`amb-clinica`, `amb-dupla`, `amb-pre`, de
  `S.ambienteDe`): aço na clínica de atendimento; tom de agrupamento com um
  traço também na DIREITA (como chave abrangendo as duas) na reserva das duas
  clínicas; cinza neutro na pré-clínica (`--pre-*`).
- **Pontual → âmbar** (30/10/2026, "mais destaque no que for pontual"): a
  única cor quente da agenda (`--pont-*`, com par no tema escuro), por cima
  do ambiente — âmbar chapado na clínica, listras âmbar × cinza na
  pré-clínica, contorno âmbar no ambiente sem cadeira. Azul × laranja
  separa nos três daltonismos.
- **Cor escolhida → vence o preenchimento** (30/10/2026): campo `cor` da
  reserva, um id da paleta fixa `Dados.CORES_RESERVA` (Okabe-Ito: azul,
  celeste, verde, amarelo, laranja, vermelho, rosa, cinza) ou `null` =
  automática. **Só a coordenação escolhe** (05/11/2026, `S.podeEscolherCor`
  = `agenda.editar`): o campo "Cor na agenda" não aparece para o professor,
  e `criarPontual`/`criarRecorrencia` gravam `null` quando quem cria não pode
  escolher. A coordenação escolhe ao criar, ao editar e no Editar da fila,
  antes de aprovar. `S.corValida` descarta id fora da paleta. A cor
  de verdade mora no CSS (`.cor-<id>` define `--cf/--cs/--co`; o tema
  escuro deriva fundo e texto da cor forte). Com cor escolhida, o
  tracejado e o ícone ainda dizem pontual, e as listras ainda dizem
  pré-clínica. O papel continua sem cor (impressão sem fundo).
- **Tipo de reserva → desenho**: ícone de traço fino (Lucide, `U.icone`) ↻
  recorrente, calendário-1 pontual, capelo na pós; a pontual mantém a borda
  tracejada (e listras por cima do tom no gantt).

Os **botões do filtro são os próprios marcadores** e fazem as vezes de legenda:
clicar esconde ou mostra aquele tipo (riscado = escondido). Junto deles,
disciplina e professor coordenador por lista. O filtro vale para Semana, Dia,
Recorrências e para a folha impressa — que diz no subtítulo que é filtrada.
`casaFiltros` recebe OCORRÊNCIA; `casaFiltrosRegra` é a mesma regra sobre o
documento da recorrência. No gantt, a pista de um agrupamento cujo ambiente o
filtro esconde inteiro some.

**Aba "Por disciplina"**: todas as reservas de UMA disciplina no semestre, numa
grade de semanas × dias (seg–sáb), com encontros, horas, cadeiras por encontro
e clínicas; embaixo a lista dos documentos (recorrências com os dias, pontuais
com a situação — pedido pendente aparece só aqui, porque não reserva). Entra
também pelo "Ver no semestre" da tela Disciplinas (`App.ir('agenda',
{ disciplinaId })`), e imprime pela folha `Impressao.disciplina`.

## Movimento — a camada que o design system não trazia

O Industry não define movimento nenhum: é um desenho técnico — canto vivo,
traço de 1px, marca de registro, e o botão primário como única peça sólida. A
camada de animação (`styles.css`, no fim) sai desse caráter, e não de um kit
genérico: **mecanismo, não bolha** — uma prancheta que recebe a folha, um
plotter que traça, um painel que acende fileira por fileira.

- **Eixo reto, e o que cresce cresce de uma BORDA.** `translateY` no toque e
  na entrada; `scaleY` do topo no bloco da agenda, `scaleX` da esquerda na
  barra do gantt e na de horas — traço saindo da caneta, nunca inflando do
  meio. Nada de rotação, elástico ou salto: a peça assenta e para, que é o que
  `--mov-encaixe` (`cubic-bezier(.2,0,0,1)`) faz.
- **A troca de tela é ENCADEADA**, e é daí que vem a evidência sem lentidão:
  uma varredura de 2px (o plotter) corre o topo do conteúdo em 420ms enquanto
  as peças entram em degraus de `--mov-passo` (55ms) — da quarta em diante
  todas juntas, porque encadear vinte cartões seria fila, não movimento.
  Tokens: `--mov-toque` 90ms, `--mov-base` 140ms, `--mov-tela` 260ms,
  `--mov-longo` 420ms.
- **O painel de cadeiras acende em varredura.** A grade tem 7 colunas fixas,
  então o degrau vai no resto da divisão por 7 (`:nth-child(7n+N)`) e o efeito
  se repete fileira a fileira. As 70 cadeiras da pré-clínica maior saem de
  graça: são 6 regras, não 70 atrasos.
- **A propriedade é sempre NOMEADA.** `transition:all` aqui pegaria `top` e
  `height` dos blocos da agenda — que são horário de início e duração — e a
  grade inteira passaria a escorregar a cada redesenho.
- **Só na TROCA, nunca em cada redesenho.** `App.ir` levanta `trocouDeTela` e
  `desenhar()` põe a classe `.troca-tela` na CASCA (`.app`), que cobre o
  cabeçalho e o `main`; `recarregar()` não. Sem isso, cada gravação — que
  remonta tudo para mostrar o toast — reanimaria a tela, e o app viraria um
  piscar constante. Ir para a rota em que já se está também não anima, e por
  isso trocar de aba dentro da Agenda (Semana/Dia) não reanima a grade.
- **O que de propósito não tem movimento**: o fantasma do arraste na agenda
  (tem de grudar no cursor; transição ali é atraso visível), a posição dos
  blocos na grade, e a folha de impressão.
- **`prefers-reduced-motion: reduce` zera tudo** — 1ms em toda animação e
  transição, atrasos zerados, o `translateY` do toque desligado e as duas
  varreduras em `display:none`, porque são decorativas e não podem nem
  piscar. É regra de acessibilidade, não preferência. Conferido com
  `chrome --headless --force-prefers-reduced-motion`.

## Lançar pelo clique na grade

A Agenda cria ocupação como um calendário: clicar no vazio abre o formulário
já preenchido. `Registro.montar(alvo, { inicial })` é o caminho — `inicial`
aceita `{ data, inicio, fim, agrupamentoId, escopo }` e **confere tudo** antes
de entrar no formulário, porque clique devolve coordenada de tela, não
garantia de que o agrupamento existe ou de que a data cabe no semestre.

- **Semana: pressiona, arrasta e solta**, como numa agenda de calendário. O
  eixo Y da coluna vira horário, encaixado em meia hora, e o **fantasma**
  mostra a faixa escolhida com os horários escritos dentro. Ele some sobre um
  bloco existente, porque ali o gesto pertence ao detalhe da ocupação.
- **Não existe mais ouvinte de `click` na coluna, e isso é de propósito.**
  Clicar sem arrastar é o arraste de comprimento zero, que a mesma conta
  resolve (vira a faixa mínima). Manter os dois abria o formulário duas vezes
  no mesmo gesto.
- A faixa arrastada é **inclusiva** do slot sob o cursor (daí o `+30`), nunca
  menor que a faixa mínima, e arrastar **para cima** vale igual — o topo é o
  menor dos dois pontos. Passar do fechamento encosta no fim e puxa o começo
  para trás, em vez de gerar uma faixa que a validação recusaria.
- Os ouvintes de `mousemove`/`mouseup` do arraste vão no **documento**, não na
  coluna: o cursor sai dela o tempo todo durante o gesto, e soltar o botão lá
  fora não pode deixar o arraste pela metade. `arrastando` é um só, de módulo,
  para as outras cinco colunas se calarem enquanto ele existe.
- `mousedown` chama `preventDefault()` e `<html>` ganha `.arrastando-agenda`
  (que desliga `user-select`): sem isso o navegador entende o gesto como
  seleção de texto e pinta meia tela de azul.
- O que **não** existe: rolagem automática quando o arraste passa do fim da
  área visível da grade. A faixa fica presa no limite, e a pessoa rola e
  ajusta o horário no formulário.
- **A faixa de 15px à direita de cada coluna é reservada e nenhum bloco a
  ocupa.** Não é margem: é o que garante alvo de clique em QUALQUER horário,
  por mais cheia que a coluna esteja. Sem ela, duas ocupações lado a lado
  tomam a largura inteira e lançar uma terceira turma naquele horário fica
  impossível — foi exatamente o que a coordenação relatou em 18/09/2026
  ("não consegui clicar na agenda e marcar").
- **O clique na semana não sabe de clínica, então o formulário escolhe a
  primeira com cadeira LIVRE naquele horário** (`primeiroEscopoLivre`,
  registro.js). Cair sempre na Clínica 1 fazia o formulário abrir já
  bloqueado sempre que ela estivesse cheia, com as outras vazias ao lado — e
  na tela isso se lê como "a agenda não deixa lançar", não como "troque de
  clínica". A quantidade ainda não foi informada nesse momento: o seletor de
  clínica mostra quantas sobram em cada uma, e é ali que a pessoa acerta.
  O pré-preenchimento vai para a PRIMEIRA linha do formulário.
- **Dia:** a pista do agrupamento dá mais: o eixo X vira horário (encaixado em
  meia hora) e o eixo Y diz qual das duas clínicas foi apontada — faixa de
  cima é escopo `a`, a de baixo é `b`. As guias horizontais levam
  `pointer-events:none`, senão o clique na linha de 1px não chega à trilha.
- **Onde não dá para criar não há affordance nenhuma.** `podeCriarEm(data)`
  cobre a mesma faixa que o formulário aceita — de hoje a dois anos à frente
  (o fim do semestre deixou de ser limite em 14/12/2026). **Hoje aceita lançamento**; o que não existe é
  cadastro retroativo, e isso é regra antiga da validação do formulário, não
  da tela.
- **Dia passado se anuncia sozinho, sem texto.** Classe `.passado` nas células
  da semana, na pista do dia e no chip do seletor: hachura diagonal de baixo
  contraste (`repeating-linear-gradient` sobre `--line-soft`, funciona nos dois
  temas) mais o cabeçalho da coluna apagado. A hachura fica ATRÁS dos blocos,
  que são opacos e seguem legíveis. Pedido explícito da coordenação: indicar
  "de forma simples e intuitiva, sem descrições" — então nada de legenda, nada
  de tooltip explicando a regra.
- O modo padrão do clique é **pontual**: dia e hora concretos descrevem uma
  atividade única. Trocar para recorrente preserva horário, dia da semana
  (vira o único dia marcado) e começo da vigência.
- A duração de partida do clique simples é a **faixa mínima**, não o turno.
  Turno é atalho do formulário, e aplicá-lo por conta própria sobrescreveria o
  horário que a pessoa acabou de apontar — mais ainda agora, que ela pode
  arrastar a duração exata que quer.

## Impressão e PDF

**Não há biblioteca de PDF, e não vai haver** — o projeto é ES5 sem bundler.
`js/impressao.js` monta um documento limpo, anexa ao `<body>` **fora de
`#raiz`** e chama `window.print()`; o CSS de impressão esconde `#raiz` e
mostra só ele. O PDF sai pelo destino "Salvar como PDF" do navegador, e
`document.title` é trocado na hora para o arquivo não sair chamado "Ocupa ·
Controle de clínicas…".

Não use `window.open`: o bloqueador de pop-up derruba sem avisar e sem deixar
a pessoa entender por que nada aconteceu.

- Quatro folhas: semana (paisagem, **gantt de uma linha por dia**), dia
  (retrato, uma tabela por agrupamento, com a coluna das cadeiras),
  recorrências (retrato) e **disciplina no semestre** (retrato, lista por mês;
  05/10/2026). O botão da Agenda imprime **a vista aberta, com o filtro
  aplicado** e dito no subtítulo; Relatórios traz semana e recorrências como
  cartão.
- **A semana impressa NÃO é a grade da tela**, e isso é decisão, não
  esquecimento. A grade reserva a altura de todas as horas do dia nas seis
  colunas: uma semana com três ocupações gastaria a folha inteira em espaço
  vazio e ainda quebraria a página no meio de uma coluna. No papel o eixo X é
  o horário e cada **linha é um dia** — o contrário do gantt diário, onde as
  linhas são os agrupamentos. A linha cresce só o quanto as faixas empilhadas
  exigirem (`faixasDoDia`), dia vazio ocupa 22pt, e `.g-linha` é indivisível
  na quebra de página. Uma semana cheia cabe numa folha; foi verificado
  gerando o PDF de verdade com Chrome headless.
- `S.janelaHoras` é a mesma da tela — o papel e a tela precisam abrir e fechar
  o dia na mesma hora. `S.baldesPorHora` **deixou de existir** em 21/09/2026:
  nem a tela nem o papel trabalham mais por hora cheia.
- **A folha se apoia em BORDA, não em fundo.** O navegador imprime sem cor de
  fundo por padrão: traço contínuo é aula recorrente, tracejado é atividade
  pontual, e "2 clínicas" vai por escrito.
- A orientação do papel entra como `<style>` com `@page` criado e descartado
  junto do documento — `@page` não aceita seletor de classe.
- A limpeza é do evento `afterprint`; o prazo de 120 s é só rede de segurança
  para o navegador que não dispara o evento, senão o título da página ficaria
  trocado para sempre.

### "Criar pulando as datas sem cadeira" — o que estava quebrado

(Até 05/10/2026 o botão se chamava "pulando as datas em conflito". Hoje ele
aparece quando faltam cadeiras em algumas datas da recorrência e, sem elas, a
MESMA alocação cabe em todas as outras — a recorrente usa as mesmas cadeiras
toda semana. Quando a falta vem de cadeiras livres em datas diferentes, que
nenhuma alocação única cobre, o botão não aparece e o aviso manda ajustar
quantidade, horário ou clínica.)

Até 18/09/2026 esse botão **nunca funcionou, e ainda derrubava o sistema**. Ele
criava a recorrência e só então chamava `cancelarOcorrencia` para cada data
pulada. Duas consequências, as duas graves:

- o resumo que vai para o índice é congelado dentro de `gravarOcupacaoNaNuvem`
  com as exceções que a regra tiver **naquele instante** — lista vazia. A
  transação revalidava contra as mesmas datas em choque que motivaram o botão
  e **sempre recusava**;
- o `cancelarOcorrencia` disparado em seguida grava
  `set({excecoes}, {merge:true})` no mesmo documento, correndo com a transação.
  Chegando primeiro, criava em `ocupacoes` um documento **só com `excecoes`** —
  sem `dias`, sem horário. Esse órfão voltava pelo onSnapshot e estourava
  TypeError em `r.dias.indexOf`, derrubando Agenda, Agora, Painel e Relatórios
  de todo mundo.

Agora as datas puladas entram **na criação**, por `dados.pular`, antes da
transação. E `ocupacaoUtil()` põe em quarentena, na entrada do estado, todo
documento de ocupação que a agenda não consegue montar — os órfãos que já
estiverem gravados somem da tela em vez de levar o resto junto.

## Sobreposição — a transação

Com duas pessoas gravando ao mesmo tempo, validar-e-gravar é condição de corrida,
e o Firestore não tem constraint de exclusão como o Postgres.

**O SDK web não aceita `transaction.get()` de consulta, só de documento.** Reler
"as ocupações da clínica naquela data" dentro da transação é impossível no
browser — isso só existe no Admin SDK.

Por isso existe `indices/{agrupamentoId}`: um documento com a forma compacta de
tudo que ocupa aquele agrupamento. A transação lê esse único documento, revalida
a sobreposição contra ele e grava índice e ocupação atomicamente. Cabe folgado
em 1 MiB.

A revalidação compara escopo (interseção de clínicas), horário e datas
concretas — expandindo recorrências e descontando exceções e encerramento.
Cobre recorrente×recorrente, pontual×pontual e recorrente×pontual. Desde
05/10/2026 o que ela protege é a CADEIRA: cada item do índice leva as
`cadeiras` que segura (ausente = o escopo inteiro, que é o item antigo), e a
transação escolhe as da reserva nova entre as que sobram — ver "Reserva por
QUANTIDADE de cadeiras".

Custo: quatro documentos quentes, um por agrupamento. Se um dia virar gargalo,
o índice se divide por mês.

---

## Acesso

Três níveis — `coordenador`, `professor`, `tecnico` — e **19 permissões** em
`acesso.js` (`alunos.vincular` saiu em 05/10/2026 junto com a turma, e
`agenda.editar` entrou em 29/10/2026; `cadeira.ocupar` significa trocar as
cadeiras das próprias reservas). "Técnico de manutenção" é só rótulo de tela. Não existe perfil
"administrador"; coordenador cumpre esse papel.

A tela Acessos (e, pelo outro lado, a tela Disciplinas) também vincula o professor às disciplinas (gravado em
`disciplinas.professores`, por `acessos.editar`).

O único portão é a coleção `autorizados`, aplicada **no servidor** pelas Security
Rules. Concessão e suspensão acontecem pela tela Acessos, dentro do app.

O antigo `app/js/autorizados.js` **foi removido de propósito**. Se você sentir
vontade de recriar uma lista no código, não faça: duas fontes de verdade foi
exatamente o bug que custou caro aqui.

### Security Rules — o que está publicado

- Nada é legível ou gravável sem estar em `autorizados` com `ativo == true`.
- O nível vem sempre do banco, nunca do cliente.
- `autorizados`: criar, remover e mudar `nivel`/`ativo` → só coordenador.
  Cada pessoa atualiza o **próprio** documento, mas só os campos
  `ultimoAcesso` e `nome` (`diff().affectedKeys().hasOnly([...])`).
  Sem essa restrição de campos, um professor se promoveria a coordenador.
- `config`, `agrupamentos`, `clinicas`, `disciplinas`, `turmas`, `alunos`,
  `matriculas` → escrita só de coordenador. (É por isso que o vínculo
  professor ↔ disciplina mora em `disciplinas`: funciona sem mexer no console.)
- `manutencoes` → coordenador ou técnico.
- `ocupacoes`, `indices`, `atribuicoes` → coordenador ou professor.
  (`ocupacoes` e `indices` são gravados na mesma transação: quem escreve um
  precisa poder escrever o outro.)
- `match /{document=**}` fecha o resto.

Se uma operação legítima falhar por permissão, **ajuste a regra, não contorne
pelo código.** As regras são a única barreira real.

### Consent screen

Externo, **em produção** (publicado em 28/08/2026). Não exige verificação do
Google porque o app usa só escopos básicos, tem dois domínios autorizados e
nenhum logo. Se alguém subir um logo ou pedir escopo sensível, isso muda e cai
no processo de verificação.

Domínios autorizados no Auth: `localhost`, `ocupa-odonto.firebaseapp.com`,
`ocupa-odonto.web.app`, `controle-de-clinicas-odonto.vercel.app`.

---

## Regras de negócio a preservar

- Faixa mínima de 120 minutos
- Turnos (manhã 07:40–11:20, tarde 13:40–17:20, noite 18:20–22:00) são
  **atalho do formulário, não restrição**: preenchem início e término de uma
  vez, e a digitação livre do horário continua valendo. Vivem em
  `Dados.TURNOS`. **Vários podem ser marcados** (05/10/2026): o início é o do
  primeiro e o término o do último. A marcação do botão é derivada do horário
  no formulário, não um estado à parte — não transforme turno em campo gravado
  na ocupação
- **Toda reserva informa quantas cadeiras usa**; o sistema escolhe quais, da
  menor para a maior, e o resto da clínica segue reservável — **menos a
  pré-clínica, reservada sempre inteira**
- **Tipo da ocupação é só `graduacao` ou `pos`.** Os sete tipos antigos
  (reposicao, avaliacao, evento…) vivem em `Dados.TIPOS_LEGADOS`, fora do
  formulário: servem só para `rotuloTipoAtividade` conseguir exibir ocupação
  já gravada. Não acrescente nada lá. `aula` é o tipo fixo das recorrentes,
  que não têm campo de tipo
- **O título da ocupação é DERIVADO, não digitado**: `tipo · disciplina`, ou
  `tipo · nome de quem pediu` quando a pontual é "Outros"
  (`tituloPontual` em `store.js`); na recorrente, só a disciplina. Não recrie o
  campo de título — cada pessoa escrevia num formato diferente. O texto antigo
  sobrevive em `tituloOriginal` e aparece no detalhe da ocorrência só quando
  existe. A turma vai na descrição, nunca no título
- **Manutenção não é do professor.** Abrir chamado é coordenação ou técnico;
  encerrar, idem. O professor mantém `estrutura.ver` para saber qual cadeira
  está interditada, mas não abre registro
- Bloqueio da mesma CADEIRA em duas reservas no mesmo horário (a clínica pode
  ter várias reservas ao mesmo tempo)
- Ocupação das duas clínicas do mesmo agrupamento — **menos nas pré-clínicas**,
  que são agrupamentos de uma clínica só e por isso só se reservam sozinhas
- Numeração contínua de cadeiras nas clínicas de atendimento, 1 a 112; cada
  pré-clínica numera as suas do 1 (1–70 e 1–20)
- Cancelamento segue a matriz de `acesso.js`: professor cancela o que é dele
- Manutenção exige motivo; o impacto na capacidade é calculado automaticamente
- Com o banco vazio, o coordenador vê a tela de provisionamento; professor e
  técnico veem mensagem de espera

---

## Regras de trabalho

1. **`main` publica em produção.** Um push quebrado derruba o sistema no ar.
2. Teste em `http://localhost:3000`, que já é domínio autorizado.
3. **Valide no navegador antes de empurrar.** Checagem estática não basta:
   um `sed` já apagou uma chamada de `S.sair()` e deixou meio comentário,
   quebrando o parse do app inteiro — o balanceamento de chaves passou limpo e
   só o navegador pegou.
   `_auditoria/harness.html` existe para isso: carrega o app inteiro trocando
   só o `nuvem.js` por um dublê com acervo de mentira, e `?perfil=` entra como
   coordenador, professor ou técnico sem login e sem tocar em produção. Fora
   de `app/`, então não é publicado.
   Para conferir folha impressa, `?imprimir=semana|dia|recorrencias` monta o
   documento e o deixa no DOM. Com ele dá para gerar o PDF de verdade e ver
   quebra de página e altura real:
   `chrome --headless --print-to-pdf=saida.pdf --no-pdf-header-footer
   "http://localhost:3000/_auditoria/harness.html?imprimir=semana"`.
   O botão "ver folha impressa" promove as regras `@media print` para screen,
   para inspecionar a folha na tela com o CSS de impressão de verdade.
   `?tela=agenda&vista=semana` abre a vista pedida assim que o acervo carrega —
   o Chrome headless só sabe carregar uma URL e fotografar, e sem isso toda
   captura sai do Painel. `?denso=1` (botão "semana cheia") enche a segunda de
   ocupações cruzadas: é o único jeito de ver a largura das colunas da semana
   sob pressão, porque o acervo magro do dublê nunca faz duas disputarem espaço.
   Desde 05/10/2026 o acervo MISTURA os dois modelos, como produção: reservas
   antigas por turma e integrais, reservas novas com disciplina e cadeiras
   contadas (duas na mesma pré-clínica, no mesmo horário), e as especializações
   "Implantodontia T1/T2" para a limpeza do cadastro ter o que juntar. O
   índice da transação de mentira nasce SEMEADO com o acervo — vazio, ela não
   via choque nenhum e escondia a classe de defeito que existe para pegar.
   `?imprimir=disciplina` monta a folha da disciplina `d1`.
   Desde 25/11/2026 o dublê guarda em `__banco` o que foi gravado (com merge e
   hora), e `?emails=1` liga os avisos por e-mail contra o servidor local — ver
   "Avisos por e-mail ao professor".
4. Nunca reescreva um arquivo digitando conteúdo vindo de saída de ferramenta
   (pode estar truncada). Edite in place.
5. Não semeie nem edite dados de produção pelo console do Firebase sem avisar.
   Dados de teste criados durante verificação devem ser limpos depois.
6. Segredos (token do Deploy Hook, client secret) ficam nos painéis. Não vão
   para o repositório nem para o chat.

---

## Estado atual (28/08/2026)

Funcionando e verificado ponta a ponta pela tela real: login, provisionamento,
concessão de acesso, ocupação recorrente, ocupação pontual, recusa de
sobreposição (inclusive escopo duplo) e ciclo de manutenção.

Banco no estado limpo de produção: 4 agrupamentos, 8 clínicas, `config` e dois
coordenadores — `setorbiunichristus@gmail.com` e `napa21@christus.com.br`.

Em 18/09/2026 entraram, verificados em navegador nos três perfis: lançamento
pelo clique na grade, folha de impressão/PDF e cadastro de especialização da
pós. A verificação rodou contra um `window.Nuvem` de mentira — o código de
produção inteiro, com o Firestore trocado —, e não contra o banco real: nenhum
dado de produção foi criado ou alterado.

Em 05/10/2026 entraram, verificados no harness nos três perfis (sem tocar em
produção): reserva por quantidade de cadeiras com alocação automática e troca
pelo professor; turnos múltiplos; várias ocupações pontuais num envio;
disciplina sem turma, com a turma na "Descrição/Turma"; vínculo professor ↔
disciplina pela tela Acessos; limpeza do cadastro; marcadores e filtros da
agenda; aba "Por disciplina"; e a especialidade fora dos seletores de clínica.

Em 29/10/2026 entraram, verificados no harness nos três perfis: os três
ambientes sem cadeira, a agenda e as folhas objetivas (clínica + disciplina)
e a edição de qualquer reserva pela coordenação.

Em 30/10/2026 (pedidos da Elisa Lima Verde), verificados no harness nos três
perfis: ordem das clínicas na semana, pontual em âmbar, descrição/turma no
bloco e na folha, nomes curtos dos ambientes, folha sem "2 clínicas",
turnos isolados (manhã e noite sem a tarde) na recorrente e na pontual, e a
cor escolhida por reserva.

Em 09/11/2026 (áudios da Elisa de 05/11), verificados no harness nos três
perfis: cor só pela coordenação, pré-clínicas reservadas inteiras e "Editar"
do pedido pendente na fila do Painel.
No mesmo dia, turnos separados (manhã e noite sem a tarde) passaram a ficar
marcados no mesmo cartão, também na edição.

Em 16/11/2026, verificado no harness nos três perfis: o vínculo professor ↔
disciplina também pela tela Disciplinas (graduação e pós), aparecendo em
Acessos e no formulário do professor, e vice-versa.

Em 25/11/2026 entraram, com o envio DESLIGADO, os avisos por e-mail ao
professor (função `/api/avisos`, `js/avisos.js` e a chave em Parâmetros).
Verificados no harness nos três perfis e em 40 testes da função, sem enviar
e-mail nenhum e sem tocar no banco de produção.

Em 30/11/2026 (pedido da Elisa), "Editar este encontro": muda uma data da
recorrência sem mexer na regra — exceção + pontual na mesma transação, com
desfazer, cancelar, excluir/recuperar e encerrar coerentes. Verificado no
harness nos três perfis (com o e-mail pela função local) e em 42 testes da
função; nenhum e-mail real e nada gravado em produção.

Em 22/12/2026 (pedido da Elisa), nome da disciplina no lugar do código nos
rótulos (fila, painel, agenda, ocupação agora, acessos). Verificado no harness
nos três perfis e nos 42 testes da função.

### Pendências

- **Ligar os avisos por e-mail**: pôr `AVISOS_SMTP_USUARIO` e `AVISOS_SMTP_SENHA`
  no painel da Vercel, fazer novo deploy, Enviar teste e Ligar em Estrutura →
  Parâmetros
- **Os três ambientes entram no banco no primeiro login de um coordenador**
  depois do deploy (`S.completarEstrutura`); conferir que apareceram em
  Estrutura

- **Rodar a limpeza do cadastro em produção** (Disciplinas → "Revisar e
  limpar", coordenação): junta "… T1/T2" no nome, grava disciplina/professor
  nas reservas antigas e o vínculo dos professores. Até lá tudo funciona pelo
  legado embutido (`S.disciplinaIdDe` etc.), mas as disciplinas com "T" no nome
  continuam separadas
- **Vincular os professores às disciplinas em Acessos**: só os que eram
  coordenadores de turma herdam o vínculo; os demais veem só "Outros" no
  formulário até a coordenação vincular
- As reservas anteriores a 05/10/2026 seguem INTEGRAIS (clínica inteira) até
  alguém ajustar as cadeiras delas em "Alterar cadeiras"
- Trocar o e-mail de contato de `privacidade.html`, `termos.html` e do consent
  screen por um endereço institucional, quando houver
- Revisão jurídica das duas páginas pela Christus
- E-mail de anúncio para a coordenação (Andréa Galvão, Filipe Frota, Murilo)
- Remover a branch `feat/lista-de-acessos`
