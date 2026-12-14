/* nuvem.js — Firebase: inicialização, leitura em bloco, assinaturas e
   escrita transacional.

   Builds "compat" de propósito: o app é ES5 estrito, com IIFEs penduradas em
   window e dependência resolvida pela ordem das tags <script>. O SDK modular
   pressupõe ESM e bundler, que este projeto não tem. Os compat expõem o
   global `firebase` e encaixam no padrão existente.

   Esta camada não conhece regra de negócio: ela busca, assina e grava.
   Quem sabe o que é conflito de horário é o store. */
(function (global) {
  'use strict';

  /* A apiKey do Firebase é identificador público do projeto, não segredo —
     pode ir para o repositório. Quem protege os dados são as Security
     Rules do lado do servidor. */
  var CONFIG = {
    apiKey: 'AIzaSyCz_yKNT4grtM2fj8OKEZASqjdDQFwaPhA',
    authDomain: 'ocupa-odonto.firebaseapp.com',
    projectId: 'ocupa-odonto',
    storageBucket: 'ocupa-odonto.firebasestorage.app',
    messagingSenderId: '771816455765',
    appId: '1:771816455765:web:42339758c221bea6ee1edc'
  };

  /* Coleções carregadas inteiras no boot. O volume é pequeno — 6
     agrupamentos, 10 clínicas, um semestre de ocupações — então cabe tudo em
     memória e as leituras do store seguem síncronas.
     `turmas` e `alunos` não têm mais tela desde 05/10/2026, mas continuam
     sendo lidas: a reserva gravada antes disso aponta para a TURMA, e é dela
     que sai a disciplina e o professor até a limpeza do cadastro gravar os
     dois na própria reserva; o nome de aluno das atribuições antigas sai de
     `alunos`. `matriculas` saiu da leitura junto com o vínculo de alunos. */
  var COLECOES = [
    'agrupamentos', 'clinicas', 'autorizados', 'disciplinas', 'turmas',
    'alunos', 'ocupacoes', 'manutencoes', 'atribuicoes'
  ];

  /* Coleções que mudam pela mão de outras pessoas e por isso são assinadas.
     `disciplinas` entrou em 05/10/2026: é nela que mora o vínculo do
     professor, e um professor recém-vinculado precisa ver a disciplina no
     formulário sem recarregar a página. */
  var VIVAS = ['ocupacoes', 'manutencoes', 'autorizados', 'atribuicoes', 'disciplinas'];

  var auth = null, db = null, pronto = false;
  var cancelamentos = [];

  function iniciar() {
    if (pronto) return true;
    if (!global.firebase || !global.firebase.initializeApp) return false;
    global.firebase.initializeApp(CONFIG);
    auth = global.firebase.auth();
    db = global.firebase.firestore();
    /* Sessão sobrevive ao fechar a aba; é o comportamento que as pessoas
       esperam de um sistema interno. */
    try { auth.setPersistence(global.firebase.auth.Auth.Persistence.LOCAL); } catch (e) { }
    pronto = true;
    return true;
  }

  function disponivel() { return pronto; }

  /* ── Autenticação ─────────────────────────────────────────────────── */
  function entrarComGoogle() {
    var p = new global.firebase.auth.GoogleAuthProvider();
    p.setCustomParameters({ prompt: 'select_account' });
    return auth.signInWithPopup(p);
  }
  function sair() { return auth.signOut(); }
  function aoMudarSessao(cb) { return auth.onAuthStateChanged(cb); }
  function contaAtual() { return auth ? auth.currentUser : null; }
  /* ID token da sessão, para /api/avisos. O SDK renova sozinho. */
  function tokenAtual() {
    var u = contaAtual();
    return u ? u.getIdToken() : global.Promise.reject({ erro: 'sessao' });
  }

  /* ── Leitura ──────────────────────────────────────────────────────── */
  function docsDe(snap) {
    var saida = [];
    snap.forEach(function (d) {
      var o = d.data() || {};
      o.id = d.id;
      saida.push(o);
    });
    return saida;
  }

  function lerColecao(nome) {
    return db.collection(nome).get().then(function (snap) { return docsDe(snap); });
  }

  function lerAutorizado(email) {
    return db.collection('autorizados').doc(String(email).trim().toLowerCase())
      .get().then(function (d) {
        if (!d.exists) return null;
        var o = d.data() || {};
        o.id = d.id;
        return o;
      });
  }

  function lerConfig() {
    return db.collection('config').doc('sistema').get().then(function (d) {
      return d.exists ? (d.data() || {}) : null;
    });
  }

  /* Carrega tudo de uma vez. Devolve um objeto {colecao: [documentos]}. */
  function carregarTudo() {
    var saida = {};
    var pedidos = COLECOES.map(function (nome) {
      return lerColecao(nome).then(function (l) { saida[nome] = l; });
    });
    pedidos.push(lerConfig().then(function (c) { saida.config = c; }));
    return global.Promise.all(pedidos).then(function () { return saida; });
  }

  /* ── Assinaturas ──────────────────────────────────────────────────── */
  /* aoMudar(nomeDaColecao, documentos) sempre que a coleção mudar no
     servidor — inclusive por gravação de outra pessoa. */
  function assinarVivas(aoMudar) {
    encerrarAssinaturas();
    VIVAS.forEach(function (nome) {
      var parar = db.collection(nome).onSnapshot(function (snap) {
        aoMudar(nome, docsDe(snap));
      }, function (erro) {
        if (global.console) global.console.warn('assinatura de ' + nome + ' falhou:', erro.message);
      });
      cancelamentos.push(parar);
    });
  }
  function encerrarAssinaturas() {
    cancelamentos.forEach(function (f) { try { f(); } catch (e) { } });
    cancelamentos = [];
  }

  /* ── Escrita ──────────────────────────────────────────────────────── */
  function novoId(colecao) { return db.collection(colecao).doc().id; }

  function gravar(colecao, id, dados) {
    return db.collection(colecao).doc(String(id)).set(dados, { merge: true })
      .then(function () { return id; });
  }
  function apagar(colecao, id) {
    return db.collection(colecao).doc(String(id)).delete();
  }
  function apagarVarios(colecao, ids) {
    if (!ids.length) return global.Promise.resolve();
    var lote = db.batch();
    ids.forEach(function (id) { lote.delete(db.collection(colecao).doc(String(id))); });
    return lote.commit();
  }

  /* ── Gravação transacional de ocupação ────────────────────────────────
     O problema: validar-e-gravar em dois passos é corrida. Duas pessoas
     passam na validação e as duas gravam por cima uma da outra.

     A saída natural seria reler as ocupações dentro da transação, mas o SDK
     web só aceita `transaction.get()` de DOCUMENTO, nunca de consulta — o
     que existe no Admin SDK não existe aqui. Então mantemos um documento de
     índice por agrupamento, indices/{agrupamentoId}, com a forma compacta de
     tudo que ocupa aquele agrupamento. A transação lê ESSE documento,
     revalida contra ele e grava os dois — índice e ocupação — atômicamente.

     Cabe folgado em 1 MiB: um semestre inteiro de um agrupamento são algumas
     centenas de linhas de {id, escopo, dias, inicio, fim, vigencia}.

     `validar(indice)` é do store e devolve null quando pode gravar, ou a
     mensagem do choque quando não pode. Ele também pode COMPLETAR `dados` e
     `resumoParaIndice` antes da gravação — é assim que as cadeiras da
     reserva são escolhidas dentro da transação, contra o índice que acabou
     de ser lido, e não contra o cache, que pode estar atrasado. Se o
     Firestore repetir a transação por disputa, validar roda de novo e
     escolhe de novo.

     `agrupamentoAnterior` é da edição que muda a reserva de agrupamento: a
     entrada dela sai do índice antigo NA MESMA transação. Toda leitura vem
     antes de toda escrita, que é a regra da transação do Firestore. */
  function gravarOcupacao(agrupamentoId, ocupacaoId, dados, validar, resumoParaIndice, agrupamentoAnterior) {
    var refIndice = db.collection('indices').doc(String(agrupamentoId));
    var refOcup = db.collection('ocupacoes').doc(String(ocupacaoId));
    var refAntigo = agrupamentoAnterior && agrupamentoAnterior !== agrupamentoId
      ? db.collection('indices').doc(String(agrupamentoAnterior)) : null;

    return db.runTransaction(function (t) {
      return global.Promise.all([t.get(refIndice), refAntigo ? t.get(refAntigo) : null]).then(function (lidos) {
        var d = lidos[0], dAntigo = lidos[1];
        var indice = d.exists ? (d.data() || {}) : { agrupamentoId: agrupamentoId, itens: [] };
        if (!indice.itens) indice.itens = [];

        var choque = validar(indice.itens);
        if (choque) return global.Promise.reject({ conflito: true, mensagem: choque });

        var itens = indice.itens.filter(function (i) { return i.id !== ocupacaoId; });
        itens.push(resumoParaIndice);

        t.set(refOcup, dados, { merge: true });
        t.set(refIndice, { agrupamentoId: agrupamentoId, itens: itens }, { merge: true });
        if (refAntigo) {
          var antigos = (dAntigo && dAntigo.exists && dAntigo.data() && dAntigo.data().itens) ? dAntigo.data().itens : [];
          t.set(refAntigo, {
            agrupamentoId: agrupamentoAnterior,
            itens: antigos.filter(function (i) { return i.id !== ocupacaoId; })
          }, { merge: true });
        }
        return ocupacaoId;
      });
    });
  }

  /* Remoção precisa sair do índice também, senão o espaço fica ocupado por
     um fantasma que nenhuma tela mostra. */
  function removerOcupacao(agrupamentoId, ocupacaoId) {
    var refIndice = db.collection('indices').doc(String(agrupamentoId));
    var refOcup = db.collection('ocupacoes').doc(String(ocupacaoId));
    return db.runTransaction(function (t) {
      return t.get(refIndice).then(function (d) {
        var itens = (d.exists && d.data() && d.data().itens) ? d.data().itens : [];
        t.set(refIndice, {
          agrupamentoId: agrupamentoId,
          itens: itens.filter(function (i) { return i.id !== ocupacaoId; })
        }, { merge: true });
        t.delete(refOcup);
        return true;
      });
    });
  }

  /* Exclusão REVERSÍVEL: a entrada sai do índice, o documento FICA. As duas
     coisas na mesma transação, e nenhuma das duas é dispensável — apagar o
     documento não deixaria nada para recuperar, e deixar a entrada no índice
     faria a reserva sumir de todas as telas e continuar bloqueando o horário,
     que é o fantasma descrito no comentário de removerOcupacao. */
  function desindexarOcupacao(agrupamentoId, ocupacaoId, dados) {
    var refIndice = db.collection('indices').doc(String(agrupamentoId));
    var refOcup = db.collection('ocupacoes').doc(String(ocupacaoId));
    return db.runTransaction(function (t) {
      return t.get(refIndice).then(function (d) {
        var itens = (d.exists && d.data() && d.data().itens) ? d.data().itens : [];
        t.set(refIndice, {
          agrupamentoId: agrupamentoId,
          itens: itens.filter(function (i) { return i.id !== ocupacaoId; })
        }, { merge: true });
        t.set(refOcup, dados, { merge: true });
        return ocupacaoId;
      });
    });
  }

  /* ── Transação de VÁRIAS ocupações (30/11/2026) ───────────────────────
     Para o que mexe em dois documentos que não podem divergir: o encontro
     alterado de uma recorrência (a exceção na regra E a pontual nova),
     desfazer essa alteração, cancelar o encontro alterado, e excluir ou
     encerrar a recorrência levando junto os encontros alterados dela.
     Gravar a exceção por um `set` separado, correndo com a transação da
     pontual, é o defeito que já derrubou o sistema uma vez (ver o "Criar
     pulando" em store.js): aqui tudo vai no mesmo `runTransaction`.

       ler.indices    agrupamentos cujos índices são lidos
       ler.ocupacoes  ocupações lidas (null quando o documento não existe)
       decidir(lido)  lido = { indices: { agrupamentoId: itens },
                               ocupacoes: { id: documento | null } }
                      devolve a mensagem do choque (string), ou o plano:
                      { gravar: { id: dados (merge) }, apagar: [ids],
                        indices: { agrupamentoId: itens } }

     Como em `gravarOcupacao`, esta camada não sabe de regra: quem decide é
     o store. Toda leitura vem antes de toda escrita, e se o Firestore repetir
     a transação por disputa, `decidir` roda de novo sobre o que foi relido. */
  function unicos(lista) {
    var saida = [];
    (lista || []).forEach(function (x) { if (x && saida.indexOf(String(x)) === -1) saida.push(String(x)); });
    return saida;
  }
  function transacaoOcupacoes(ler, decidir) {
    var ags = unicos(ler.indices), ids = unicos(ler.ocupacoes);
    function refIndice(ag) { return db.collection('indices').doc(ag); }
    function refOcup(id) { return db.collection('ocupacoes').doc(id); }
    return db.runTransaction(function (t) {
      var leituras = ags.map(function (ag) { return t.get(refIndice(ag)); })
        .concat(ids.map(function (id) { return t.get(refOcup(id)); }));
      return global.Promise.all(leituras).then(function (lidos) {
        var lido = { indices: {}, ocupacoes: {} };
        ags.forEach(function (ag, i) {
          var d = lidos[i];
          lido.indices[ag] = (d.exists && d.data() && d.data().itens) ? d.data().itens : [];
        });
        ids.forEach(function (id, i) {
          var d = lidos[ags.length + i];
          if (!d.exists) { lido.ocupacoes[id] = null; return; }
          var o = d.data() || {};
          o.id = id;
          lido.ocupacoes[id] = o;
        });
        var plano = decidir(lido);
        if (typeof plano === 'string') return global.Promise.reject({ conflito: true, mensagem: plano });
        Object.keys(plano.gravar || {}).forEach(function (id) {
          t.set(refOcup(id), plano.gravar[id], { merge: true });
        });
        (plano.apagar || []).forEach(function (id) { t['delete'](refOcup(id)); });
        Object.keys(plano.indices || {}).forEach(function (ag) {
          t.set(refIndice(ag), { agrupamentoId: ag, itens: plano.indices[ag] }, { merge: true });
        });
        return true;
      });
    });
  }

  /* ── Backup e virada de semestre (10/12/2026) ─────────────────────────
     O SDK web não lista as coleções do banco, então a lista é escrita aqui.
     Ela é TUDO o que o sistema grava ou já gravou: as nove do boot, mais
     `config`, `matriculas` (legado, fora da leitura desde 05/10/2026) e
     `indices`. Coleção nova no sistema entra aqui também, senão fica fora
     do backup sem ninguém perceber. */
  var COLECOES_BACKUP = [
    'config', 'autorizados', 'agrupamentos', 'clinicas', 'disciplinas',
    'turmas', 'alunos', 'matriculas', 'ocupacoes', 'manutencoes',
    'atribuicoes', 'indices'
  ];

  /* Valor do Firestore -> JSON, sem perda. Os tipos que o JSON não tem viram
     um objeto marcado com `__tipo`, de onde se reconstrói o valor original
     (Timestamp guarda segundos e nanos; o `iso` é só para leitura). */
  function serializar(v) {
    if (v === undefined || v === null) return null;
    var fs = global.firebase && global.firebase.firestore;
    if (fs) {
      if (fs.Timestamp && v instanceof fs.Timestamp) {
        return { __tipo: 'timestamp', segundos: v.seconds, nanos: v.nanoseconds, iso: v.toDate().toISOString() };
      }
      if (fs.GeoPoint && v instanceof fs.GeoPoint) return { __tipo: 'geopoint', lat: v.latitude, lng: v.longitude };
      if (fs.DocumentReference && v instanceof fs.DocumentReference) return { __tipo: 'referencia', caminho: v.path };
      if (fs.Blob && v instanceof fs.Blob) return { __tipo: 'bytes', base64: v.toBase64() };
    }
    if (Array.isArray(v)) return v.map(serializar);
    if (typeof v === 'object') {
      var o = {};
      Object.keys(v).forEach(function (k) { o[k] = serializar(v[k]); });
      return o;
    }
    return v;
  }

  /* Lê TODAS as coleções do servidor, cruas: { colecao: [{ id, dados }] }.
     Não passa pelo cache do store, que é traduzido (autorizados vira
     usuarios, ocupações quebradas ficam de quarentena). */
  function lerBackup() {
    var saida = {};
    return global.Promise.all(COLECOES_BACKUP.map(function (nome) {
      return db.collection(nome).get().then(function (snap) {
        var l = [];
        snap.forEach(function (d) { l.push({ id: d.id, dados: serializar(d.data() || {}) }); });
        l.sort(function (a, b) { return a.id < b.id ? -1 : a.id > b.id ? 1 : 0; });
        saida[nome] = l;
      });
    })).then(function () { return saida; });
  }

  /* Apaga em lotes de 400 (o teto do Firestore é 500 por lote), um lote por
     vez. Lote que falha não desfaz os anteriores: quem chama relê o banco e
     roda de novo, e o que já saiu não está mais lá para apagar. */
  function apagarEmLotes(colecao, ids, aoAvancar) {
    var feitos = 0;
    var lotes = [];
    for (var i = 0; i < ids.length; i += 400) lotes.push(ids.slice(i, i + 400));
    return lotes.reduce(function (p, lote) {
      return p.then(function () {
        var b = db.batch();
        lote.forEach(function (id) { b['delete'](db.collection(colecao).doc(String(id))); });
        return b.commit().then(function () {
          feitos += lote.length;
          if (aoAvancar) aoAvancar(colecao, feitos, ids.length);
        });
      });
    }, global.Promise.resolve()).then(function () { return feitos; });
  }

  /* Tira do índice as entradas destas ocupações, numa transação: na
     virada pode haver alguém reservando o semestre novo ao mesmo tempo, e
     regravar o índice inteiro por fora apagaria a reserva dele. Entrada que
     já saiu não faz falta — rodar de novo não muda nada. */
  function tirarDoIndice(agrupamentoId, ids) {
    var fora = {};
    ids.forEach(function (id) { fora[id] = true; });
    var ref = db.collection('indices').doc(String(agrupamentoId));
    return db.runTransaction(function (t) {
      return t.get(ref).then(function (d) {
        if (!d.exists) return 0;
        var itens = (d.data() && d.data().itens) || [];
        var resto = itens.filter(function (i) { return !fora[i.id]; });
        if (resto.length !== itens.length) t.update(ref, { itens: resto });
        return itens.length - resto.length;
      });
    });
  }

  /* Atualiza só o resumo no índice — usado quando a ocupação muda de
     vigência ou é encerrada, sem sair do sistema. */
  function atualizarIndice(agrupamentoId, ocupacaoId, resumo) {
    var refIndice = db.collection('indices').doc(String(agrupamentoId));
    return db.runTransaction(function (t) {
      return t.get(refIndice).then(function (d) {
        var itens = (d.exists && d.data() && d.data().itens) ? d.data().itens : [];
        itens = itens.filter(function (i) { return i.id !== ocupacaoId; });
        if (resumo) itens.push(resumo);
        t.set(refIndice, { agrupamentoId: agrupamentoId, itens: itens }, { merge: true });
        return true;
      });
    });
  }

  global.Nuvem = {
    iniciar: iniciar, disponivel: disponivel, COLECOES: COLECOES,
    entrarComGoogle: entrarComGoogle, sair: sair,
    aoMudarSessao: aoMudarSessao, contaAtual: contaAtual, tokenAtual: tokenAtual,
    lerAutorizado: lerAutorizado, lerColecao: lerColecao, lerConfig: lerConfig,
    carregarTudo: carregarTudo,
    assinarVivas: assinarVivas, encerrarAssinaturas: encerrarAssinaturas,
    novoId: novoId, gravar: gravar, apagar: apagar, apagarVarios: apagarVarios,
    gravarOcupacao: gravarOcupacao, removerOcupacao: removerOcupacao,
    desindexarOcupacao: desindexarOcupacao, atualizarIndice: atualizarIndice,
    transacaoOcupacoes: transacaoOcupacoes,
    COLECOES_BACKUP: COLECOES_BACKUP, lerBackup: lerBackup,
    apagarEmLotes: apagarEmLotes, tirarDoIndice: tirarDoIndice
  };
})(window);
