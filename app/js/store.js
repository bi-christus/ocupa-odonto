/* store.js — estado, persistência e regras de negócio.
   Toda leitura de agenda passa por ocorrencias(): recorrências são
   expandidas em ocorrências concretas e mescladas às atividades pontuais. */
(function (global) {
  'use strict';
  var C = global.Core, A = global.Acesso, D = global.Dados;
  var N = global.Nuvem;
  var VERSAO = 6;

  var estado = null;
  var ouvintes = [];
  var usuarioAtual = null;

  /* ── Estado em memória ────────────────────────────────────────────────
     O acervo inteiro cabe em memória — 4 agrupamentos, 8 clínicas, um
     semestre de ocupações — então as LEITURAS do sistema continuam
     síncronas, servidas deste cache. Só as ESCRITAS são assíncronas.
     É o que permitiu trocar o armazenamento sem reescrever as sete telas. */
  function vazio() {
    return {
      versao: VERSAO,
      periodoLetivo: '',
      semestre: { inicio: '', fim: '' },
      parametros: {
        faixaMinimaMin: 120, capacidadeSemanalH: 60, bloquearSobreposicao: true,
        exigirMotivoManutencao: true, exigirAprovacaoProfessor: true,
        /* Ausência no banco vale DESLIGADO: o envio de e-mail só começa
           quando a coordenação liga, em Estrutura. */
        enviarEmails: false,
        aberturaPadrao: '07:00', fechamentoPadrao: '22:00'
      },
      agrupamentos: [], clinicas: [], usuarios: [], alunos: [], disciplinas: [],
      turmas: [], recorrencias: [], pontuais: [], manutencoes: [], atribuicoes: []
    };
  }

  /* Documento de ocupação que a agenda consegue montar. Quarentena de
     entrada, e não zelo: o antigo "criar pulando as datas em conflito" podia
     gravar em `ocupacoes` um documento só com `excecoes` — sem `dias`, sem
     horário —, e a primeira expansão da agenda estourava TypeError em
     `r.dias.indexOf`, derrubando Agenda, Agora, Painel e Relatórios de todo
     mundo. O caminho que criava esses órfãos foi fechado em 18/09/2026, mas
     os que já estiverem gravados continuam chegando pelo onSnapshot.
     Ignorá-los aqui é o que impede um documento quebrado de derrubar o
     sistema inteiro — eles somem da tela, que é o que já acontecia na
     prática, só que sem levar o resto junto. */
  function ocupacaoUtil(o) {
    if (!o || !o.inicio || !o.fim) return false;
    if (o.tipo === 'pontual') return !!o.data;
    return !!(o.dias && o.dias.length) && !!o.vigenciaInicio && !!o.vigenciaFim;
  }

  /* Traduz o formato do Firestore para o formato que as telas já conhecem.
     Duas traduções valem nota:
       autorizados  -> usuarios   (o campo `nivel` vira `perfil`)
       ocupacoes    -> recorrencias + pontuais, separadas por `tipo`
     Assim nenhuma view precisou saber que os dados mudaram de lugar.
     `matriculas` -> turma.alunos saiu em 05/10/2026, junto com a turma: o
     vínculo de alunos deixou de existir na tela. As turmas ainda são lidas,
     cruas, só para as reservas antigas acharem a disciplina delas. */
  function hidratar(bruto) {
    var e = vazio();
    var cfg = bruto.config || {};
    if (cfg.periodoLetivo) e.periodoLetivo = cfg.periodoLetivo;
    if (cfg.semestre && cfg.semestre.inicio) e.semestre = cfg.semestre;
    if (cfg.parametros) {
      Object.keys(cfg.parametros).forEach(function (k) { e.parametros[k] = cfg.parametros[k]; });
    }

    e.agrupamentos = (bruto.agrupamentos || []).slice().sort(function (a, b) {
      return String(a.id).localeCompare(String(b.id));
    });
    /* Ordenar só por `primeiraCadeira` deixou de bastar em 22/09/2026: as duas
       pré-clínicas também começam no 1, e três clínicas empatadas davam uma
       ordem que dependia de como o Firestore tivesse devolvido a lista. O
       agrupamento desempata, e a ordem passa a ser a das abas: atendimento
       primeiro, pré-clínicas depois. */
    var ordemAg = {};
    e.agrupamentos.forEach(function (g, i) { ordemAg[g.id] = i; });
    function posAg(id) { return ordemAg[id] === undefined ? 99 : ordemAg[id]; }
    e.clinicas = (bruto.clinicas || []).slice().sort(function (a, b) {
      return posAg(a.agrupamentoId) - posAg(b.agrupamentoId) ||
        (a.primeiraCadeira || 0) - (b.primeiraCadeira || 0);
    });

    e.usuarios = (bruto.autorizados || []).map(function (a) {
      return {
        id: a.id, email: a.id,
        nome: a.nome || String(a.id).split('@')[0],
        perfil: a.nivel,
        ativo: a.ativo !== false,
        criadoEm: a.criadoEm || null,
        ultimoAcesso: a.ultimoAcesso || null
      };
    });

    e.alunos = (bruto.alunos || []).slice();
    e.disciplinas = (bruto.disciplinas || []).slice();
    e.turmas = (bruto.turmas || []).slice();

    (bruto.ocupacoes || []).forEach(function (o) {
      if (!ocupacaoUtil(o)) return;
      if (!o.excecoes) o.excecoes = [];
      if (o.tipo === 'pontual') e.pontuais.push(o); else e.recorrencias.push(o);
    });

    e.manutencoes = (bruto.manutencoes || []).slice();
    e.atribuicoes = (bruto.atribuicoes || []).slice();
    return e;
  }

  /* Carrega tudo do Firestore e liga as assinaturas. Devolve promessa. */
  function carregar() {
    estado = vazio();
    return N.carregarTudo().then(function (bruto) {
      estado = hidratar(bruto);
      N.assinarVivas(aoChegarMudanca);
      return estado;
    });
  }

  /* Uma coleção mudou no servidor — inclusive por gravação de outra pessoa.
     Reidrata só o que aquela coleção alimenta e avisa a interface. */
  function aoChegarMudanca(colecao, documentos) {
    if (!estado) return;
    if (colecao === 'ocupacoes') {
      estado.recorrencias = [];
      estado.pontuais = [];
      documentos.forEach(function (o) {
        if (!ocupacaoUtil(o)) return;
        if (!o.excecoes) o.excecoes = [];
        if (o.tipo === 'pontual') estado.pontuais.push(o); else estado.recorrencias.push(o);
      });
    } else if (colecao === 'autorizados') {
      estado.usuarios = documentos.map(function (a) {
        return {
          id: a.id, email: a.id, nome: a.nome || String(a.id).split('@')[0],
          perfil: a.nivel, ativo: a.ativo !== false,
          criadoEm: a.criadoEm || null, ultimoAcesso: a.ultimoAcesso || null
        };
      });
      /* Perder o acesso enquanto se está dentro do sistema tem de ter
         efeito imediato, não só no próximo login. */
      if (usuarioAtual) {
        var eu = porId(estado.usuarios, usuarioAtual.id);
        if (!eu || eu.ativo === false) { sair(); return; }
        usuarioAtual = eu;
      }
    } else if (colecao === 'disciplinas') {
      estado.disciplinas = documentos;
    } else if (colecao === 'manutencoes') {
      estado.manutencoes = documentos;
    } else if (colecao === 'atribuicoes') {
      estado.atribuicoes = documentos;
    }
    emitir();
  }

  function assinar(fn) { ouvintes.push(fn); }
  function emitir() { ouvintes.forEach(function (f) { f(); }); }
  /* Antes gravava no localStorage e avisava. Agora cada escrita fala com o
     Firestore por conta própria, e isto só reflete a mudança na tela. */
  function commit() { emitir(); }

  /* ── Sessão e permissões ────────────────────────────────────────────
     A identidade vem do Firebase Auth; o nível vem do documento
     autorizados/{email}. Uma coisa não substitui a outra: estar
     autenticado no Google não é estar autorizado neste sistema. */
  function usuario() { return usuarioAtual; }
  function euId() { return usuarioAtual ? usuarioAtual.id : null; }
  function pode(perm) { return A.pode(usuarioAtual, perm); }

  function perfilValido(id) {
    for (var i = 0; i < A.PERFIS.length; i++) if (A.PERFIS[i].id === id) return true;
    return false;
  }
  function recusa(motivo, mensagem) { return { ok: false, motivo: motivo, mensagem: mensagem }; }

  /* Recusa que também desfaz a autenticação: ficar logado no Google sem
     poder entrar no sistema deixaria o usuário preso numa tela sem saída. */
  function negar(motivo, mensagem) {
    usuarioAtual = null;
    return N.sair().then(function () { return recusa(motivo, mensagem); },
      function () { return recusa(motivo, mensagem); });
  }

  /* Abre o popup do Google. Devolve promessa de {ok:true, usuario} ou
     {ok:false, motivo, mensagem}. */
  function entrar() {
    return N.entrarComGoogle().then(function (cred) {
      return conferir(cred && cred.user);
    }, function (e) {
      var cod = e && e.code;
      if (cod === 'auth/popup-closed-by-user' || cod === 'auth/cancelled-popup-request') {
        return recusa('cancelado', 'Entrada cancelada.');
      }
      if (cod === 'auth/popup-blocked') {
        return recusa('popup_bloqueado',
          'O navegador bloqueou a janela do Google. Libere os pop-ups deste endereço e tente de novo.');
      }
      if (cod === 'auth/unauthorized-domain') {
        return recusa('dominio_nao_autorizado',
          'Este endereço não está entre os domínios autorizados do Firebase Auth.');
      }
      return recusa('falha', 'Não foi possível falar com o Google: ' + ((e && e.message) || cod || 'erro desconhecido'));
    });
  }

  /* Confere a conta autenticada contra a lista e, se passar, carrega o
     acervo. É chamada tanto no login quanto na reabertura da aba, quando o
     Firebase devolve a sessão que já existia. */
  function conferir(conta) {
    if (!conta || !conta.email) {
      return negar('sem_email', 'A conta Google não informou um endereço de e-mail.');
    }
    var email = String(conta.email).trim().toLowerCase();
    return N.lerAutorizado(email).then(function (reg) {
      if (!reg) {
        return negar('nao_autorizado',
          'Este e-mail não está na lista de acesso ao sistema. Fale com a coordenação.');
      }
      if (reg.ativo !== true) {
        return negar('suspenso', 'O seu acesso está suspenso. Fale com a coordenação.');
      }
      if (!perfilValido(reg.nivel)) {
        return negar('perfil_invalido',
          'O nível configurado para este e-mail é inválido: "' + reg.nivel + '".');
      }
      usuarioAtual = {
        id: email, email: email,
        nome: reg.nome || conta.displayName || email.split('@')[0],
        perfil: reg.nivel, ativo: true,
        criadoEm: reg.criadoEm || null, ultimoAcesso: reg.ultimoAcesso || null
      };
      return carregar().then(function () {
        /* Melhor esforço: se as regras não deixarem a pessoa escrever no
           próprio registro, o login não pode falhar por causa disso. */
        N.gravar('autorizados', email, {
          ultimoAcesso: C.carimbo(),
          nome: usuarioAtual.nome
        })['catch'](function () { });
        return { ok: true, usuario: usuarioAtual };
      });
    }, function (e) {
      return negar('leitura_negada',
        'Não foi possível consultar a lista de acesso: ' + ((e && e.message) || 'erro desconhecido'));
    });
  }

  function sair() {
    usuarioAtual = null;
    N.encerrarAssinaturas();
    return N.sair().then(function () { emitir(); }, function () { emitir(); });
  }


  /* ── Seletores ────────────────────────────────────────────────────── */
  function porId(lista, id) {
    for (var i = 0; i < lista.length; i++) if (lista[i].id === id) return lista[i];
    return null;
  }
  /* Datas ISO comparam corretamente como texto; estas duas só existem para
     deixar as intenções de clamp legíveis. */
  function maiorISO(a, b) { if (!a) return b; if (!b) return a; return a > b ? a : b; }
  function menorISO(a, b) { if (!a) return b; if (!b) return a; return a < b ? a : b; }
  function clinica(id) { return porId(estado.clinicas, id); }
  function nomeClinica(id) { var c = clinica(id); return c ? c.nome : '—'; }

  /* ── Agrupamentos, escopos e cadeiras ───────────────────────────────
     Um agrupamento reúne duas clínicas de 14 cadeiras (ou uma pré-clínica
     sozinha). O escopo de uma ocupação diz ONDE ela está: 'a' a primeira
     clínica, 'b' a segunda, 'ambas' as duas. QUANTAS cadeiras ela segura é
     outra conversa desde 05/10/2026 — ver "Cadeiras da reserva", mais abaixo.
     Número de cadeira é único DENTRO da clínica (contínuo de 1 a 112 nas de
     atendimento, do 1 em cada pré-clínica) e, por consequência, único dentro
     do agrupamento; a posição dentro da clínica é n - primeiraCadeira + 1. */
  function agrupamento(id) { return porId(estado.agrupamentos, id); }
  function nomeAgrupamento(id) { var g = agrupamento(id); return g ? g.nome : '—'; }
  function clinicasDoAgrupamento(id) {
    var g = agrupamento(id);
    if (!g) return [];
    return g.clinicas.map(clinica).filter(function (c) { return !!c; });
  }
  function agrupamentoDaClinica(clinicaId) {
    var c = clinica(clinicaId);
    return c ? agrupamento(c.agrupamentoId) : null;
  }
  function clinicasDoEscopo(agrupamentoId, escopo) {
    var l = clinicasDoAgrupamento(agrupamentoId);
    if (escopo === 'a') return l.slice(0, 1);
    if (escopo === 'b') return l.slice(1, 2);
    return l;
  }
  function idsDoEscopo(agrupamentoId, escopo) {
    return clinicasDoEscopo(agrupamentoId, escopo).map(function (c) { return c.id; });
  }
  function escopoCobre(agrupamentoId, escopo, clinicaId) {
    return idsDoEscopo(agrupamentoId, escopo).indexOf(clinicaId) !== -1;
  }
  /* Duas ocupações disputam espaço quando compartilham ao menos uma clínica. */
  function escoposColidem(agA, escA, agB, escB) {
    if (agA !== agB) return false;
    var a = idsDoEscopo(agA, escA), b = idsDoEscopo(agB, escB);
    for (var i = 0; i < a.length; i++) if (b.indexOf(a[i]) !== -1) return true;
    return false;
  }
  function faixaCadeiras(clinicaId) {
    var c = clinica(clinicaId);
    if (!c) return [0, -1];
    return [c.primeiraCadeira, c.primeiraCadeira + c.cadeiras - 1];
  }
  function faixaEscopo(agrupamentoId, escopo) {
    var l = clinicasDoEscopo(agrupamentoId, escopo);
    if (!l.length) return [0, -1];
    return [faixaCadeiras(l[0].id)[0], faixaCadeiras(l[l.length - 1].id)[1]];
  }
  /* Todas as cadeiras de um escopo, na ordem em que a alocação as oferece: a
     primeira clínica do agrupamento antes da segunda, e dentro de cada uma da
     menor para a maior. É o "seguindo da menor até a maior" pedido para a
     ocupação automática. */
  function poolDoEscopo(agrupamentoId, escopo) {
    var saida = [];
    clinicasDoEscopo(agrupamentoId, escopo).forEach(function (c) {
      for (var i = 0; i < c.cadeiras; i++) saida.push(c.primeiraCadeira + i);
    });
    return saida;
  }
  /* Rótulo curto do LUGAR, para bloco de agenda: o nome da clínica, ou o do
     agrupamento quando a ocupação toma as duas. O longo (rotuloEscopo) traz a
     capacidade entre parênteses e não cabe num cartão de 104px. */
  function rotuloEscopoCurto(agrupamentoId, escopo) {
    var l = clinicasDoEscopo(agrupamentoId, escopo);
    if (!l.length) return '—';
    return l.length === 1 ? l[0].nome : nomeAgrupamento(agrupamentoId);
  }
  /* Tipo de AMBIENTE reservado — um dos dois eixos dos marcadores da agenda
     (o outro é o tipo de reserva). Três valores: uma clínica de atendimento,
     as duas clínicas do agrupamento, ou uma pré-clínica de laboratório. A
     pré-clínica é reconhecida pela especialidade ou pelo nome, que é o que a
     semente grava nelas. */
  function ehPreClinica(c) {
    return !!c && /pr[ée]-?\s*cl[íi]nica/i.test(String(c.especialidade || '') + ' ' + String(c.nome || ''));
  }
  /* Ambiente SEM CADEIRA (29/10/2026) — radiologia, promoção da saúde, sala
     de situação: a reserva é do ambiente inteiro. A marca é `semCadeiras`;
     `cadeiras` zerado vale igual, para o documento gravado à mão. */
  function semCadeiras(c) {
    return !!c && (c.semCadeiras === true || !(Number(c.cadeiras) > 0));
  }
  function escopoSemCadeiras(agrupamentoId, escopo) {
    var l = clinicasDoEscopo(agrupamentoId, escopo);
    return l.length > 0 && l.every(semCadeiras);
  }
  /* Pré-clínica é reservada INTEIRA (pedido da coordenação, 05/11/2026): a
     maior e a menor funcionam cada uma como uma sala só — nada de reservar 30
     das 70. A quantidade de cadeiras continua valendo nas clínicas de
     atendimento; aqui ela é sempre a capacidade do escopo. */
  function escopoInteiro(agrupamentoId, escopo) {
    var l = clinicasDoEscopo(agrupamentoId, escopo);
    return l.length > 0 && !l.some(semCadeiras) && l.every(ehPreClinica);
  }
  function ambienteDe(agrupamentoId, escopo) {
    var l = clinicasDoEscopo(agrupamentoId, escopo);
    if (l.length > 1) return 'dupla';
    if (semCadeiras(l[0])) return 'espaco';
    return ehPreClinica(l[0]) ? 'pre' : 'clinica';
  }
  /* O número da cadeira NÃO É MAIS ÚNICO NO POLO. As oito clínicas de
     atendimento seguem numeradas de 1 a 112, mas cada pré-clínica numera as
     suas do 1 — a 5 existe na Clínica 1, na Pré-clínica maior e na menor.
     Por isso quem procura precisa dizer ENTRE QUAIS clínicas procurar; sem
     `entre`, a busca varre o polo e devolve a primeira faixa que contém o
     número, o que só é confiável na numeração contínua do atendimento.
     Todo chamador que conhece a clínica (ou a ocupação) deve passar a lista
     — é isso que impede a cadeira 5 da pré-clínica virar cadeira 5 da
     Clínica 1 na hora de gravar. */
  function clinicaDaCadeira(n, entre) {
    var l = entre || estado.clinicas;
    for (var i = 0; i < l.length; i++) {
      var f = faixaCadeiras(l[i].id);
      if (n >= f[0] && n <= f[1]) return l[i];
    }
    return null;
  }
  /* "Clínica 3" para escopo simples, "Clínicas 3 e 4 (28 cadeiras)" para duplo. */
  function rotuloEscopo(agrupamentoId, escopo) {
    var l = clinicasDoEscopo(agrupamentoId, escopo);
    if (!l.length) return '—';
    if (l.length === 1) return l[0].nome;
    return nomeAgrupamento(agrupamentoId) + ' (' + capacidadeEscopo(agrupamentoId, escopo) + ' cadeiras)';
  }
  /* "Clínicas 3 e 4 · Clínica 4 · cadeira 51". `clinica` vem de quem sabe —
     com a numeração local das pré-clínicas, deduzi-la do número sozinho
     apontaria para a clínica errada. */
  function localCadeira(n, clinica) {
    var c = clinica || clinicaDaCadeira(n);
    if (!c) return 'cadeira ' + C.pad(n);
    var ag = nomeAgrupamento(c.agrupamentoId);
    /* Agrupamento de uma clínica só se chama como ela: "Pré-clínica maior ·
       Pré-clínica maior · cadeira 05" diz a mesma coisa duas vezes. */
    return (ag === c.nome ? '' : ag + ' · ') + c.nome + ' · cadeira ' + C.pad(n);
  }
  function capacidadeEscopo(agrupamentoId, escopo) {
    return clinicasDoEscopo(agrupamentoId, escopo).reduce(function (s, c) { return s + c.cadeiras; }, 0);
  }
  function cadeirasOperantesEscopo(agrupamentoId, escopo) {
    return clinicasDoEscopo(agrupamentoId, escopo).reduce(function (s, c) {
      return s + cadeirasOperantes(c.id);
    }, 0);
  }
  function turma(id) { return porId(estado.turmas, id); }
  function disciplina(id) { return porId(estado.disciplinas, id); }
  function aluno(id) { return porId(estado.alunos, id); }
  function pessoa(id) { return porId(estado.usuarios, id); }
  function nomePessoa(id) { var u = pessoa(id); return u ? u.nome : '—'; }

  /* Linha de apoio da pista do agrupamento: as clínicas que ele reúne. Vem
     vazia quando o agrupamento tem uma clínica só com o mesmo nome — é o caso
     das pré-clínicas, que são individuais, e repetir o nome logo abaixo dele
     não informa nada. */
  function subtituloAgrupamento(agrupamentoId) {
    var l = clinicasDoAgrupamento(agrupamentoId);
    if (l.length === 1 && l[0].nome === nomeAgrupamento(agrupamentoId)) return '';
    return l.map(function (c) { return c.nome; }).join(' · ');
  }
  /* ── Disciplinas ──────────────────────────────────────────────────────
     Desde 05/10/2026 disciplina é SÓ disciplina: código e nome na
     graduação, nome na pós. A turma saiu do cadastro e do formulário — quem
     precisa dizer que turma ocupa a clínica escreve na descrição da reserva
     ("Descrição/Turma") —, e a reserva aponta direto para a disciplina
     (`disciplinaId`).

     A pós continua sendo uma `disciplina` com `nivel: 'pos'`; sem `nivel` é
     graduação, que é o estado de tudo gravado antes de 18/09/2026. A turma
     interna que o sistema criava por trás de cada especialização deixou de
     ser necessária: ela existia porque a reserva recorrente precisava de uma
     turma para herdar o professor, e agora a reserva grava o professor nela
     mesma.

     O professor é ligado às disciplinas na tela ACESSOS, e o vínculo mora
     na disciplina (`professores`, lista de e-mails). Na disciplina, e não em
     `autorizados`, porque a escrita de `disciplinas` já é da coordenação nas
     Security Rules sem restrição de campo; a de `autorizados` tem regra por
     campo, e um campo novo ali só funcionaria depois de alguém mexer no
     console — o que não pode ser pré-requisito de nada que vai para `main`. */
  var CODIGO_TURMA_POS = 'PÓS';

  function ehEspecializacao(d) { return !!d && d.nivel === 'pos'; }
  function nivelDaDisciplina(d) { return ehEspecializacao(d) ? 'pos' : 'graduacao'; }
  function porNome(a, b) { return String(a.nome).localeCompare(String(b.nome), 'pt-BR'); }
  function especializacoes() {
    return estado.disciplinas.filter(ehEspecializacao).sort(porNome);
  }
  function disciplinasDeGraduacao() {
    return estado.disciplinas.filter(function (d) { return !ehEspecializacao(d); })
      .sort(function (a, b) {
        return String(a.codigo || a.nome).localeCompare(String(b.codigo || b.nome), 'pt-BR');
      });
  }
  function disciplinasDoNivel(nivel) {
    return nivel === 'pos' ? especializacoes() : disciplinasDeGraduacao();
  }

  /* Rótulos. A guarda de `d` nulo não é zelo: o título de toda ocorrência
     passa por aqui, e uma disciplina apagada direto no console do Firebase
     estourava TypeError dentro da montagem das ocorrências — o que derruba
     Agenda, Painel e Agora de uma vez.
     O rótulo é o NOME nos dois níveis (22/12/2026, pedido da coordenação:
     "55019" não dizia nada a quem aprova). O código da graduação desce para
     a linha de apoio, e é o rótulo só de disciplina sem nome. */
  function rotuloDisciplina(d) {
    if (!d) return '—';
    return d.nome || d.codigo || '—';
  }
  function rotuloDisciplinaLongo(d) {
    if (!d) return '—';
    if (ehEspecializacao(d)) return 'Pós-graduação · ' + d.nome;
    return (d.codigo ? d.codigo + ' · ' : '') + d.nome;
  }
  function subtituloDisciplina(d) {
    if (!d) return '';
    if (ehEspecializacao(d)) return 'Pós-graduação';
    return d.nome && d.codigo ? 'cód. ' + d.codigo : '';
  }

  /* Professores vinculados. Gravados em `professores` desde 05/10/2026; a
     disciplina que ainda não tem o campo herda o vínculo antigo, que era o
     professor coordenador de cada TURMA dela. A limpeza do cadastro grava
     essa herança no documento — depois dela, nada mais lê turma para isso. */
  function professoresDaDisciplina(d) {
    if (!d) return [];
    if (Array.isArray(d.professores)) return d.professores.slice();
    var saida = [];
    estado.turmas.forEach(function (t) {
      if (t.disciplinaId !== d.id || !t.professorCoordenadorId) return;
      if (saida.indexOf(t.professorCoordenadorId) === -1) saida.push(t.professorCoordenadorId);
    });
    return saida;
  }
  function disciplinasDoProfessor(uid) {
    return estado.disciplinas.filter(function (d) {
      return professoresDaDisciplina(d).indexOf(uid) !== -1;
    });
  }

  /* ── Leitura da reserva, com o legado embutido ─────────────────────────
     Reserva gravada antes de 05/10/2026 não tem `disciplinaId`: aponta para
     uma turma. A recorrente também não tem `responsavelId` — ele saía da
     turma na hora de montar a ocorrência. Estas funções resolvem as duas
     formas, e nenhuma tela deve ler `disciplinaId`/`responsavelId` cru de um
     DOCUMENTO de reserva (a ocorrência já vem resolvida). A limpeza do
     cadastro grava o que hoje é derivado, e a partir dela o legado deixa de
     ser consultado. */
  function turmaLegada(o) { return (o && o.turmaId) ? turma(o.turmaId) : null; }
  function disciplinaIdDe(o) {
    if (!o) return null;
    if (o.disciplinaId) return o.disciplinaId;
    var t = turmaLegada(o);
    return t ? t.disciplinaId : null;
  }
  function disciplinaDe(o) { return disciplina(disciplinaIdDe(o)); }
  function responsavelDe(o) {
    if (!o) return null;
    if (o.responsavelId) return o.responsavelId;
    var t = turmaLegada(o);
    return t ? t.professorCoordenadorId : null;
  }
  /* A turma passou a ser escrita na descrição. Na reserva antiga ela estava
     no cadastro de turma e é trazida para o mesmo lugar: "T1 · …". A turma
     interna da pós ('PÓS') não diz nada a ninguém e fica de fora. */
  function rotuloTurmaTexto(codigo) {
    var c = String(codigo || '').trim();
    if (!c || c === CODIGO_TURMA_POS) return '';
    return /^t/i.test(c) ? c : 'Turma ' + c;
  }
  function descricaoDe(o) {
    if (!o) return '';
    var base = String(o.descricao || o.observacao || '').trim();
    if (!o.disciplinaId) {
      var t = turmaLegada(o);
      var tt = t ? rotuloTurmaTexto(t.codigo) : '';
      if (tt && base.indexOf(tt) === -1) base = tt + (base ? ' · ' + base : '');
    }
    return base;
  }
  /* Graduação ou pós. A reserva nova grava o tipo; a recorrente antiga era
     sempre 'aula' e a pontual antiga podia ter um dos sete tipos legados —
     nos dois casos quem decide é o nível da disciplina. */
  function nivelDe(o) {
    if (o && (o.tipoAtividade === 'pos' || o.tipoAtividade === 'graduacao')) return o.tipoAtividade;
    var d = disciplinaDe(o);
    return d ? nivelDaDisciplina(d) : 'graduacao';
  }

  /* O código não é pedido a ninguém — a pós não trabalha com código de
     disciplina. Ele existe porque o documento e as colunas de CSV anteriores
     à pós contam com ele. Sequencial sobre o que já está cadastrado. */
  function proximoCodigoPos() {
    var maior = 0;
    estado.disciplinas.forEach(function (d) {
      var m = /^POS-(\d+)$/.exec(String(d.codigo || ''));
      if (m && Number(m[1]) > maior) maior = Number(m[1]);
    });
    return 'POS-' + C.pad(maior + 1);
  }

  /* ── Manutenção: capacidade efetiva ───────────────────────────────── */
  function manutencoesAbertas(clinicaId) {
    return estado.manutencoes.filter(function (m) {
      return m.status === 'aberta' && (!clinicaId || m.clinicaId === clinicaId);
    });
  }
  /* `numero` é o número GLOBAL da cadeira. `clinicaId` é opcional e serve
     apenas para estreitar a busca. */
  function cadeiraEmManutencao(clinicaId, numero) {
    var abertas = manutencoesAbertas(clinicaId);
    for (var i = 0; i < abertas.length; i++) if (abertas[i].cadeira === numero) return abertas[i];
    return null;
  }
  /* Conta cadeiras DISTINTAS interditadas: dois chamados abertos na mesma
     cadeira não podem descontar duas cadeiras da capacidade. */
  function cadeirasInterditadas(clinicaId) {
    var f = faixaCadeiras(clinicaId), vistas = {}, total = 0;
    manutencoesAbertas(clinicaId).forEach(function (m) {
      if (m.cadeira < f[0] || m.cadeira > f[1]) return;
      if (vistas[m.cadeira]) return;
      vistas[m.cadeira] = true; total++;
    });
    return total;
  }
  function cadeirasOperantes(clinicaId) {
    var c = clinica(clinicaId);
    if (!c) return 0;
    return c.cadeiras - cadeirasInterditadas(clinicaId);
  }

  /* ── Cadeiras da reserva ──────────────────────────────────────────────
     Até 05/10/2026 a reserva era sempre INTEGRAL: reservar uma clínica
     tomava todas as cadeiras dela, e nada mais cabia ali no mesmo horário.
     Desde então a reserva diz QUANTAS cadeiras usa (`cadeirasPedidas`) e o
     sistema escolhe QUAIS (`cadeirasAlocadas`), da menor para a maior, entre
     as que nenhuma outra reserva segura naquele horário. O resto da clínica
     continua livre para outras reservas até as cadeiras acabarem — e as
     escolhidas já nascem marcadas como ocupadas, sem o professor registrar
     uma a uma.

     Três estados de documento:
       · com `cadeirasAlocadas` — reserva nova (ou ajustada): segura aquelas;
       · só com `cadeirasPedidas` — pedido do professor ainda não aprovado:
         não segura cadeira, como não segura horário; elas são escolhidas na
         aprovação;
       · sem nenhum dos dois — reserva gravada antes da mudança. Continua
         INTEGRAL, segurando o escopo inteiro, até alguém ajustar as cadeiras
         dela: não há como adivinhar quantas ela usaria.
     `cadeiras`, sem sufixo, é o nome antigo e segue ignorado: está gravado
     com valores de antes de 17/09/2026 que ninguém confirma mais.

     A alocação é a MESMA em todas as datas da reserva — a recorrente usa as
     mesmas cadeiras toda semana. Por isso uma cadeira só é livre para ela se
     estiver livre em TODAS as datas em que ela cai. */
  function numeroCrescente(a, b) { return a - b; }
  function ehIntegral(o) {
    return !!o && !Array.isArray(o.cadeirasAlocadas) && !o.cadeirasPedidas;
  }
  function quantidadeDe(o) {
    if (!o) return 0;
    if (Array.isArray(o.cadeirasAlocadas)) return o.cadeirasAlocadas.length;
    if (o.cadeirasPedidas) return Number(o.cadeirasPedidas) || 0;
    return capacidadeEscopo(o.agrupamentoId, o.escopo);
  }
  /* Cadeiras que o DOCUMENTO segura. Pedido pendente não segura nenhuma. */
  function cadeirasDe(o) {
    if (!o) return [];
    if (Array.isArray(o.cadeirasAlocadas)) return o.cadeirasAlocadas.slice().sort(numeroCrescente);
    if (o.cadeirasPedidas) return [];
    return poolDoEscopo(o.agrupamentoId, o.escopo);
  }
  function textoCadeiras(lista) {
    return lista && lista.length ? C.faixasNumeros(lista) : '—';
  }

  /* ── Expansão de recorrências ─────────────────────────────────────── */
  /* O que toda ocorrência carrega da reserva de origem — disciplina,
     professor, nível, descrição, ambiente e cadeiras —, já resolvido, com o
     legado embutido. As telas leem daqui, nunca do documento. */
  /* A cor escolhida para a reserva, ou null (esquema automático). Valor que
     não está na paleta — gravado à mão, ou de uma paleta futura — vale como
     sem cor, em vez de virar uma classe CSS que não existe. */
  function corValida(v) {
    return (D.CORES_RESERVA || []).some(function (c) { return c.id === v; }) ? v : null;
  }
  /* Só a coordenação escolhe a cor (05/11/2026) — ao criar, ao editar e, pelo
     Editar da fila, antes de aprovar. Reserva de professor nasce automática.
     É a mesma permissão de editar reserva: cor é decisão de quem organiza a
     agenda inteira, não de quem pede um horário. */
  function podeEscolherCor() { return pode('agenda.editar'); }
  function corDoCriador(v) { return podeEscolherCor() ? corValida(v) : null; }
  function baseDaOcorrencia(o) {
    var did = disciplinaIdDe(o);
    var d = disciplina(did);
    var lista = cadeirasDe(o);
    return {
      d: d, disciplinaId: did,
      cadeiras: lista.length, cadeirasLista: lista, integral: ehIntegral(o),
      semCadeiras: escopoSemCadeiras(o.agrupamentoId, o.escopo),
      /* Só a disciplina, sem o tipo na frente: é o que a agenda e as folhas
         mostram desde 29/10/2026 ("a clínica e a disciplina", e nada mais).
         Pelo NOME, não pelo código: "ODO-402" sozinho no bloco não diz a
         ninguém qual disciplina ocupa a clínica. */
      disciplinaRotulo: d ? (d.nome || rotuloDisciplina(d)) : did ? 'Disciplina removida'
        : o.tipo === 'pontual' ? 'Outros · ' + nomePessoa(responsavelDe(o)) : 'Sem disciplina',
      responsavelId: responsavelDe(o), nivel: nivelDe(o), descricao: descricaoDe(o),
      ambiente: ambienteDe(o.agrupamentoId, o.escopo), cor: corValida(o.cor)
    };
  }
  function ocorrenciaDeRegra(r, data) {
    var b = baseDaOcorrencia(r);
    return {
      chave: 'r:' + r.id + ':' + data,
      origem: 'recorrente', origemId: r.id,
      agrupamentoId: r.agrupamentoId, escopo: r.escopo,
      data: data, inicio: r.inicio, fim: r.fim,
      disciplinaId: b.disciplinaId,
      /* Quantas e quais cadeiras a reserva segura; na reserva anterior a
         05/10/2026 é o escopo inteiro, e `integral` diz isso. */
      cadeiras: b.cadeiras, cadeirasLista: b.cadeirasLista, integral: b.integral,
      semCadeiras: b.semCadeiras, disciplinaRotulo: b.disciplinaRotulo,
      /* Pelo rótulo do Store: é o que não estoura quando a disciplina foi
         apagada por fora, no console. */
      titulo: b.d ? rotuloDisciplina(b.d) : (b.disciplinaId ? 'Disciplina removida' : 'Sem disciplina'),
      subtitulo: subtituloDisciplina(b.d),
      responsavelId: b.responsavelId,
      tipoAtividade: 'aula', nivel: b.nivel, ambiente: b.ambiente,
      descricao: b.descricao, cor: b.cor,
      /* `marca` é o que a TELA desenha (recorrente ou pontual); `origem` é o
         documento por trás, que decide como cancelar e editar. As duas só
         divergem no encontro alterado — ver `ocorrenciaDePontual`. */
      marca: 'recorrente', alterado: false
    };
  }
  /* Título DERIVADO: tipo + disciplina, ou tipo + quem pediu quando a
     atividade não tem disciplina ("Outros"). Deixou de ser campo digitado em
     17/09/2026 — cada pessoa escrevia num formato diferente e a mesma
     atividade aparecia com três nomes diferentes na agenda.
     `titulo` aparece sozinho em dez lugares (bloco da agenda, gantt, CSV,
     toasts), por isso carrega o tipo junto; o código da disciplina vai para
     `subtitulo`, como na recorrente. */
  function tituloPontual(p) {
    var did = disciplinaIdDe(p), d = disciplina(did);
    return rotuloTipoAtividade(p.tipoAtividade) + ' · ' +
      (d ? rotuloDisciplina(d) : did ? 'Disciplina removida' : nomePessoa(responsavelDe(p)));
  }
  /* O ENCONTRO ALTERADO (30/11/2026) é uma pontual com `origemRecorrenciaId`
     e `dataOriginal`: a recorrência ganhou uma exceção naquela data e a
     pontual guarda o encontro como ele ficou. Na tela ele continua sendo a
     aula do semestre — marca de recorrente, título de recorrente, mais o
     lápis de "alterado" —, porque é isso que ele é para quem lê a agenda;
     o âmbar da pontual diria "atividade avulsa", e não é. */
  function ocorrenciaDePontual(p) {
    var b = baseDaOcorrencia(p);
    var alterado = !!p.origemRecorrenciaId;
    return {
      chave: 'p:' + p.id,
      origem: 'pontual', origemId: p.id,
      agrupamentoId: p.agrupamentoId, escopo: p.escopo,
      data: p.data, inicio: p.inicio, fim: p.fim,
      disciplinaId: b.disciplinaId,
      cadeiras: b.cadeiras, cadeirasLista: b.cadeirasLista, integral: b.integral,
      semCadeiras: b.semCadeiras, disciplinaRotulo: b.disciplinaRotulo,
      titulo: alterado
        ? (b.d ? rotuloDisciplina(b.d) : (b.disciplinaId ? 'Disciplina removida' : 'Sem disciplina'))
        : tituloPontual(p),
      subtitulo: subtituloDisciplina(b.d),
      /* Só existe em ocupação gravada antes da mudança. O detalhe da agenda
         mostra quando houver, para o texto que alguém escreveu não sumir. */
      tituloOriginal: p.titulo || '',
      responsavelId: b.responsavelId,
      tipoAtividade: p.tipoAtividade, nivel: b.nivel, ambiente: b.ambiente,
      descricao: b.descricao, cor: b.cor,
      marca: alterado ? 'recorrente' : 'pontual', alterado: alterado,
      regraId: alterado ? p.origemRecorrenciaId : null,
      dataOriginal: alterado ? p.dataOriginal : null
    };
  }

  /* Filtro de agenda. Aceita null (tudo), uma string com id de clínica, ou
     { clinicaId } / { agrupamentoId }. Uma ocupação de escopo duplo aparece
     nas duas clínicas que ela toma — por isso o teste é de cobertura, e não
     de igualdade. */
  function casaFiltro(o, filtro) {
    if (!filtro) return true;
    if (typeof filtro === 'string') filtro = { clinicaId: filtro };
    if (filtro.agrupamentoId && o.agrupamentoId !== filtro.agrupamentoId) return false;
    if (filtro.clinicaId && !escopoCobre(o.agrupamentoId, o.escopo, filtro.clinicaId)) return false;
    return true;
  }

  /* Ocorrências de um dia, ordenadas por horário. */
  function ocorrenciasDoDia(data, filtro) {
    var dow = C.weekday(data), saida = [];
    /* Pelos seletores: reserva excluída não é ocupação, e pedido pendente ou
       recusado também não. Esta função é o funil de Agenda, Agora, Painel,
       relatórios e `conflitos` — filtrar aqui cobre o sistema inteiro. */
    recorrenciasAtivas().forEach(function (r) {
      if (r.dias.indexOf(dow) === -1) return;
      if (data < r.vigenciaInicio || data > r.vigenciaFim) return;
      /* encerradaEm é o primeiro dia inválido: "de hoje em diante" inclui hoje. */
      if (r.encerradaEm && data >= r.encerradaEm) return;
      for (var i = 0; i < r.excecoes.length; i++) if (r.excecoes[i].data === data) return;
      var o = ocorrenciaDeRegra(r, data);
      if (!casaFiltro(o, filtro)) return;
      saida.push(o);
    });
    pontuaisAtivas().forEach(function (p) {
      if (p.data !== data) return;
      var o = ocorrenciaDePontual(p);
      if (!casaFiltro(o, filtro)) return;
      saida.push(o);
    });
    return saida.sort(function (a, b) {
      return C.toMin(a.inicio) - C.toMin(b.inicio) ||
        String(a.agrupamentoId).localeCompare(String(b.agrupamentoId));
    });
  }

  function ocorrenciasIntervalo(ini, fim, filtro) {
    var saida = [], d = ini;
    var guarda = 0;
    while (d <= fim && guarda++ < 400) {
      saida = saida.concat(ocorrenciasDoDia(d, filtro));
      d = C.addDays(d, 1);
    }
    return saida;
  }

  /* Datas em que uma regra ocorre dentro de um intervalo. */
  function datasDaRegra(dias, vigInicio, vigFim, limite) {
    var saida = [], d = vigInicio, guarda = 0;
    while (d <= vigFim && guarda++ < 400) {
      if (dias.indexOf(C.weekday(d)) !== -1) {
        saida.push(d);
        if (limite && saida.length >= limite) break;
      }
      d = C.addDays(d, 1);
    }
    return saida;
  }

  function statusOcorrencia(o) {
    var hoje = C.hojeISO(), agora = C.agoraHHMM();
    if (o.data < hoje) return 'encerrada';
    if (o.data > hoje) return 'agendada';
    if (C.toMin(agora) < C.toMin(o.inicio)) return 'agendada';
    if (C.toMin(agora) >= C.toMin(o.fim)) return 'encerrada';
    return 'em_andamento';
  }

  /* ── Régua de horas da grade ──────────────────────────────────────────
     Mora aqui, e não na Agenda, porque a tela e a folha impressa precisam
     abrir e fechar o dia na MESMA hora — é o que a impressão promete. Duas
     cópias da derivação divergiriam na primeira clínica que mudasse de
     horário, e a folha passaria a mostrar uma semana que não é a que está na
     tela.

     A janela nunca é menor que 07h–21h, e cresce com o que existir: os
     horários gravados em cada clínica, os parâmetros do polo e as próprias
     ocupações das datas mostradas — uma ocupação das 22:00 às 23:00 estava
     sendo descartada em silêncio quando o teto era fixo. Devolve
     [primeiraHora, ultimaHora], ambas inclusivas. */
  var H0_MIN = 7, H1_MIN = 21;
  function janelaHoras(datas) {
    var p = estado.parametros || {};
    var ini = Math.min(H0_MIN * 60, C.toMin(p.aberturaPadrao || '07:00'));
    var fim = Math.max((H1_MIN + 1) * 60, C.toMin(p.fechamentoPadrao || '22:00'));
    estado.clinicas.forEach(function (c) {
      if (c.abertura) ini = Math.min(ini, C.toMin(c.abertura));
      if (c.fechamento) fim = Math.max(fim, C.toMin(c.fechamento));
    });
    (datas || []).forEach(function (d) {
      ocorrenciasDoDia(d).forEach(function (o) {
        ini = Math.min(ini, C.toMin(o.inicio));
        fim = Math.max(fim, C.toMin(o.fim));
      });
    });
    var h0 = Math.floor(ini / 60);
    var h1 = Math.ceil(fim / 60) - 1;
    if (h1 < h0) h1 = h0;
    if (h1 > 23) h1 = 23;
    return [h0, h1];
  }

  /* `baldesPorHora` — que jogava cada ocorrência no balde da hora em que
     começava — saiu em 21/09/2026. A tela passou a posicionar o bloco pelo
     horário e a dimensioná-lo pela duração, e a folha impressa virou gantt
     de uma linha por dia: nenhuma das duas trabalha mais por hora cheia. */

  /* ── Disputa de cadeiras ──────────────────────────────────────────────
     Substituiu o antigo `conflitos` em 05/10/2026. Ele recusava qualquer
     cruzamento de horário na mesma clínica; com a reserva por quantidade,
     duas ocupações podem dividir a clínica no mesmo horário — o que não
     podem é dividir a CADEIRA.

     Toda a conta trabalha sobre ITENS na forma do índice
     (`resumoDaOcupacao`), e é a MESMA função que roda no formulário, sobre o
     cache, e dentro da transação, sobre o índice relido. Duas cópias da
     regra, uma em cada lado, divergiriam na primeira mudança — e o
     formulário passaria a prometer o que a gravação recusa. */

  /* Cadeiras de um item do índice: as alocadas, ou o escopo inteiro no item
     de reserva integral (gravado antes de 05/10/2026, sem `cadeiras`). */
  function cadeirasDoItem(agrupamentoId, it) {
    return (it.cadeiras && it.cadeiras.length) ? it.cadeiras : poolDoEscopo(agrupamentoId, it.escopo);
  }

  /* Itens que disputam cadeira com `alvo`: alguma clínica em comum, horário
     cruzado e ao menos uma data em comum. Cada disputa leva as DATAS do
     cruzamento — é com elas que a recorrente descobre em que dia falta
     cadeira. `datasAlvo` substitui as datas do alvo quando quem pergunta já
     as tem (o formulário, antes de o item existir). */
  function disputas(agrupamentoId, alvo, itens, datasAlvo) {
    var da = datasAlvo || datasDoItem(alvo);
    var mapa = {};
    da.forEach(function (d) { mapa[d] = true; });
    var saida = [];
    itens.forEach(function (it) {
      if (it.id === alvo.id) return;
      if (!escoposColidem(agrupamentoId, alvo.escopo, agrupamentoId, it.escopo)) return;
      if (!C.sobrepoe(alvo.inicio, alvo.fim, it.inicio, it.fim)) return;
      var comuns = datasDoItem(it).filter(function (d) { return mapa[d]; });
      if (!comuns.length) return;
      saida.push({ item: it, datas: comuns, cadeiras: cadeirasDoItem(agrupamentoId, it) });
    });
    return saida;
  }
  function tomadasPor(lista) {
    var s = {};
    lista.forEach(function (x) { x.cadeiras.forEach(function (n) { s[n] = true; }); });
    return s;
  }

  /* As N menores, deixando por último as que estão em manutenção AGORA:
     cadeira interditada não impede a reserva — o conserto costuma sair antes
     da aula, e a regra de antes já era essa —, mas não é oferecida antes de
     uma que funciona. */
  function menores(agrupamentoId, candidatas, n) {
    var cls = clinicasDoAgrupamento(agrupamentoId), boas = [], ruins = [];
    candidatas.slice().sort(numeroCrescente).forEach(function (num) {
      var c = clinicaDaCadeira(num, cls);
      (c && cadeiraEmManutencao(c.id, num) ? ruins : boas).push(num);
    });
    return boas.concat(ruins).slice(0, n).sort(numeroCrescente);
  }

  function frasesLivres(n) {
    if (n === 0) return 'nenhuma está livre';
    return n === 1 ? 'só 1 está livre' : 'só ' + n + ' estão livres';
  }

  /* Escolhe as cadeiras de `alvo` (um item do índice) contra `itens`.
       opcoes.quantidade  quantas
       opcoes.preferidas  as que ela já tem — mantidas se continuarem livres
       opcoes.fixo        só confere `preferidas`, sem trocar nenhuma: é o
                          caminho de quem escolheu cadeira por cadeira
       opcoes.checar      false quando a coordenação permitiu sobreposição
     Devolve { ok, cadeiras } ou { ok:false, mensagem }. */
  function alocar(agrupamentoId, alvo, itens, opcoes) {
    var pool = poolDoEscopo(agrupamentoId, alvo.escopo);
    var noPool = {};
    pool.forEach(function (n) { noPool[n] = true; });
    var tomadas = opcoes.checar === false ? {} : tomadasPor(disputas(agrupamentoId, alvo, itens));
    var livres = pool.filter(function (n) { return !tomadas[n]; });
    var pref = opcoes.preferidas || null;

    if (opcoes.fixo) {
      var presas = (pref || []).filter(function (n) { return !noPool[n] || tomadas[n]; });
      if (presas.length) {
        return {
          ok: false, presas: presas,
          mensagem: (presas.length === 1
            ? 'A cadeira ' + presas[0] + ' já está com outra reserva neste horário'
            : 'As cadeiras ' + C.faixasNumeros(presas) + ' já estão com outra reserva neste horário') +
            '. Se pareciam livres, alguém reservou enquanto você escolhia — reveja as cadeiras.'
        };
      }
      return { ok: true, cadeiras: (pref || []).slice().sort(numeroCrescente) };
    }
    var n = opcoes.quantidade;
    if (pref && pref.length === n && pref.every(function (x) { return noPool[x] && !tomadas[x]; })) {
      return { ok: true, cadeiras: pref.slice().sort(numeroCrescente) };
    }
    if (n > 0 && livres.length >= n) return { ok: true, cadeiras: menores(agrupamentoId, livres, n) };
    /* Cobre o choque com o que já estava lá e a corrida em que alguém gravou
       enquanto o formulário era preenchido. Culpar "outra pessoa" sempre
       seria mentira na primeira situação, que é a mais comum. */
    return {
      ok: false, livres: livres.length,
      mensagem: 'Faltam cadeiras em ' + rotuloEscopoCurto(agrupamentoId, alvo.escopo) +
        ': a reserva é de ' + C.plural(n, 'cadeira', 'cadeiras') + ' e ' + frasesLivres(livres.length) +
        ' neste horário. Se a agenda parecia livre, alguém reservou enquanto você preenchia — ' +
        'reveja a quantidade, o horário ou a clínica.'
    };
  }

  /* Itens do CACHE na forma do índice: o que segura cadeira neste
     agrupamento — reservas ativas e aprovadas. Pedido pendente e reserva
     excluída ficam de fora, como ficam fora do índice. */
  /* `alterando` ({ id, data }) é o formulário de "Editar este encontro": a
     recorrência entra com aquela data já como exceção — o encontro novo
     substitui o dela ali, mas ela continua disputando cadeira em todas as
     outras datas, inclusive na nova, se o encontro mudar de dia. */
  function itensLocais(agrupamentoId, ignorarId, alterando) {
    return recorrenciasAtivas().concat(pontuaisAtivas()).filter(function (o) {
      return o.agrupamentoId === agrupamentoId && o.id !== ignorarId;
    }).map(function (o) {
      var it = resumoDaOcupacao(o);
      if (alterando && o.id === alterando.id) it.excecoes = it.excecoes.concat([alterando.data]);
      return it;
    });
  }

  /* Quanto cabe, para o formulário: dado onde, quando e quantas, diz quais
     cadeiras ficam livres em TODAS as datas, quantas ficam livres em cada
     data, quem disputa e quais seriam as escolhidas.
     `extras` são itens que ainda não existem — as outras linhas do mesmo
     formulário, que disputam cadeira com esta igual a uma reserva gravada. */
  function disponibilidade(q) {
    var ag = q.agrupamentoId;
    var pool = poolDoEscopo(ag, q.escopo);
    var alvo = { id: q.ignorarId || '__novo', escopo: q.escopo, inicio: q.inicio, fim: q.fim };
    var lista = estado.parametros.bloquearSobreposicao !== false
      ? disputas(ag, alvo, itensLocais(ag, q.ignorarId, q.alterando).concat(q.extras || []), q.datas)
      : [];
    var tomadas = tomadasPor(lista);
    var livres = pool.filter(function (n) { return !tomadas[n]; });
    var porData = {};
    q.datas.forEach(function (d) { porData[d] = {}; });
    lista.forEach(function (x) {
      x.datas.forEach(function (d) {
        x.cadeiras.forEach(function (n) { porData[d][n] = true; });
      });
    });
    var livresNaData = {};
    q.datas.forEach(function (d) {
      livresNaData[d] = pool.filter(function (n) { return !porData[d][n]; }).length;
    });
    var qtd = Number(q.quantidade) || 0;
    return {
      pool: pool, livres: livres, livresNaData: livresNaData, disputas: lista,
      /* No ambiente sem cadeira não há o que contar: ou o horário está
         livre, ou alguém já reservou o ambiente. */
      semCadeiras: escopoSemCadeiras(ag, q.escopo), ocupado: lista.length > 0,
      sugestao: qtd > 0 && livres.length >= qtd ? menores(ag, livres, qtd) : null,
      datasSemVaga: escopoSemCadeiras(ag, q.escopo)
        ? q.datas.filter(function (d) { return lista.some(function (x) { return x.datas.indexOf(d) !== -1; }); })
        : qtd > 0 ? q.datas.filter(function (d) { return livresNaData[d] < qtd; }) : []
    };
  }

  /* Para o seletor de cadeiras: de quem é cada cadeira do escopo durante a
     reserva `o` — em qualquer das datas dela, porque a alocação vale para
     todas. */
  function mapaDeCadeiras(o) {
    var resumo = resumoDaOcupacao(o);
    var lista = disputas(o.agrupamentoId, resumo, itensLocais(o.agrupamentoId, o.id));
    var donos = {};
    lista.forEach(function (x) {
      x.cadeiras.forEach(function (n) {
        if (!donos[n]) donos[n] = [];
        if (donos[n].indexOf(x.item.id) === -1) donos[n].push(x.item.id);
      });
    });
    return { pool: poolDoEscopo(o.agrupamentoId, o.escopo), donos: donos, minhas: cadeirasDe(o) };
  }

  /* ── Aprovação de pedidos ─────────────────────────────────────────────
     Com a exigência ligada, ocupação criada por PROFESSOR nasce 'pendente':
     é pedido, não reserva. Pedido NÃO entra no índice de sobreposição, então
     não segura horário — vários professores podem pedir o mesmo, e é a
     APROVAÇÃO que passa pela transação e pode falhar por choque.

     Ocupação gravada antes de 17/09/2026 não tem `situacao`. A ausência vale
     como aprovada: tratar como pendente faria a agenda inteira desaparecer
     da tela no dia do deploy.

     ATENÇÃO — hoje esta barreira é só de interface. A Security Rule de
     `ocupacoes` ainda deixa professor gravar direto, então o servidor aceita
     um registro que não passou por aqui. Enquanto a regra não for ajustada
     no console, isto é convenção de tela, não controle. */
  function exigirAprovacao() {
    return estado.parametros.exigirAprovacaoProfessor !== false;
  }
  function situacaoDe(o) { return (o && o.situacao) || 'aprovada'; }
  function ehPendente(o) { return situacaoDe(o) === 'pendente'; }
  function precisaAprovacao() {
    return !!usuarioAtual && usuarioAtual.perfil === 'professor' && exigirAprovacao();
  }

  /* ── Exclusão reversível ──────────────────────────────────────────────
     Excluir reserva não apaga documento: grava `excluidaEm` e tira a entrada
     do índice de sobreposição. As duas coisas importam — sem a marca não há
     o que recuperar; sem sair do índice a reserva desapareceria de todas as
     telas e continuaria bloqueando o horário.

     Os SELETORES abaixo existem para a regra morar num lugar só. Nesta mesma
     sequência de mudanças eu já esqueci o filtro duas vezes em telas que leem
     `estado.recorrencias`/`estado.pontuais` direto — quem monta tela nova usa
     o seletor e recebe o filtro de graça. */
  function estaExcluida(o) { return !!(o && o.excluidaEm); }
  /* A ocorrência é derivada e não serve para excluir: a exclusão é do
     DOCUMENTO. `origemId` de uma ocorrência recorrente é a regra inteira. */
  function reservaPorId(id) {
    return porId(estado.recorrencias, id) || porId(estado.pontuais, id);
  }
  function recorrenciasAtivas() {
    return estado.recorrencias.filter(function (r) { return !estaExcluida(r); });
  }
  function pontuaisAtivas() {
    return estado.pontuais.filter(function (p) {
      return !estaExcluida(p) && situacaoDe(p) === 'aprovada';
    });
  }
  /* Lixeira: as duas coleções juntas, da exclusão mais recente para a mais
     antiga, que é a ordem em que alguém procura o que acabou de apagar. */
  /* O encontro alterado que foi para a lixeira JUNTO com a recorrência (a
     mesma marca de exclusão) não é listado à parte: ele volta com ela. */
  function reservasExcluidas() {
    return estado.recorrencias.concat(estado.pontuais)
      .filter(function (o) { return estaExcluida(o) && !foiComARegra(o); })
      .sort(function (a, b) { return String(b.excluidaEm).localeCompare(String(a.excluidaEm)); });
  }
  function foiComARegra(p) {
    if (!p || !p.origemRecorrenciaId) return false;
    var r = porId(estado.recorrencias, p.origemRecorrenciaId);
    return !!r && estaExcluida(r) && r.excluidaEm === p.excluidaEm;
  }

  /* ── Encontro alterado (30/11/2026) ───────────────────────────────────
     "Editar este encontro" muda UMA data de uma recorrência sem tocar na
     regra nem nas outras semanas. No banco são dois documentos, gravados na
     MESMA transação (`N.transacaoOcupacoes`):
       · a recorrência ganha uma exceção naquela data, com `alteradaPara`
         apontando para a pontual nova;
       · a pontual nova guarda o encontro como ficou, com
         `origemRecorrenciaId` e `dataOriginal`, já aprovada e herdando o
         que o formulário não mudou (disciplina, professor, tipo, cor,
         descrição).
     Assim o encontro alterado passa pelo índice, pela alocação de cadeiras,
     pela agenda, pelos relatórios e pelas folhas como qualquer pontual, sem
     formato novo no índice.

     O que acontece com ele depois:
       · editar de novo     é editar a pontual (`editarReserva`);
       · desfazer           apaga a pontual e tira a exceção, juntos, e a
                            data volta ao horário da recorrência;
       · cancelar           apaga a pontual e a exceção vira cancelamento
                            comum, com motivo — juntos;
       · excluir a regra    leva os encontros alterados para a lixeira com a
                            mesma marca, e recuperar a regra os traz de volta;
       · encerrar a regra   leva para a lixeira os encontros alterados de
                            datas a partir do encerramento (recuperáveis um
                            a um, como qualquer reserva excluída). */
  function excecaoEm(r, data) {
    var l = (r && r.excecoes) || [];
    for (var i = 0; i < l.length; i++) if (l[i] && l[i].data === data) return l[i];
    return null;
  }
  /* A pontual que hoje faz as vezes do encontro daquela exceção, ou null
     (exceção de cancelamento, ou alteração cuja pontual saiu). Excluída
     também conta: ela pode voltar da lixeira. */
  function encontroDaExcecao(ex) {
    return ex && ex.alteradaPara ? porId(estado.pontuais, ex.alteradaPara) : null;
  }
  /* Exceção de alteração cujo encontro está de pé na agenda: para contar
     encontros, ela é encontro, não falta. */
  function alteracaoAtiva(ex) {
    var p = encontroDaExcecao(ex);
    return !!p && !estaExcluida(p);
  }
  function encontrosAlteradosDe(r) {
    return estado.pontuais.filter(function (p) { return p.origemRecorrenciaId === r.id; });
  }
  /* A recorrência tem encontro nesta data (dia da semana, vigência,
     encerramento e exceções). */
  function ocorreEm(r, data) {
    if (!r || !C.dataValida(data) || !Array.isArray(r.dias)) return false;
    if (r.dias.indexOf(C.weekday(data)) === -1) return false;
    if (data < r.vigenciaInicio || data > r.vigenciaFim) return false;
    if (r.encerradaEm && data >= r.encerradaEm) return false;
    return !excecaoEm(r, data);
  }
  /* O encontro como RESERVA, para o formulário abrir preenchido com ele: os
     dados da recorrência naquela data, lidos pelos leitores do legado. */
  function encontroComoReserva(o) {
    var r = porId(estado.recorrencias, o.origemId);
    if (!r) return null;
    return {
      id: r.id, tipo: 'pontual', agrupamentoId: r.agrupamentoId, escopo: r.escopo,
      data: o.data, inicio: r.inicio, fim: r.fim,
      disciplinaId: disciplinaIdDe(r), responsavelId: responsavelDe(r),
      tipoAtividade: nivelDe(r), descricao: descricaoDe(r), cor: r.cor || null,
      cadeirasPedidas: r.cadeirasPedidas || null,
      cadeirasAlocadas: Array.isArray(r.cadeirasAlocadas) ? r.cadeirasAlocadas.slice() : r.cadeirasAlocadas,
      situacao: 'aprovada', excecoes: []
    };
  }

  /* `excedeCapacidade` saiu em 17/09/2026 e não voltou com a quantidade, em
     05/10/2026: a quantidade não é comparada com um teto, e sim ALOCADA —
     quem decide se cabe é `alocar`, cadeira por cadeira. */

  /* ── Escrita ──────────────────────────────────────────────────────────
     Toda mutação aplica a mudança no cache PRIMEIRO e persiste em seguida.
     É o que mantém as telas chamando sem await: a interface reage na hora, e
     se a gravação falhar o cache é desfeito e a pessoa é avisada — em vez de
     ver um sucesso que não aconteceu. */
  function persistir(promessa, desfazer) {
    return promessa.then(function (v) { return { ok: true, valor: v }; },
      function (e) {
        if (desfazer) { try { desfazer(); } catch (x) { } }
        commit();
        var msg = (e && e.conflito) ? e.mensagem
          : 'Não foi possível salvar: ' + ((e && e.message) || 'falha de rede ou de permissão');
        C.toast(msg);
        if (global.console) global.console.error('falha ao gravar:', e);
        return { ok: false, erro: e, mensagem: msg };
      });
  }

  /* ── Aviso por e-mail ao professor coordenador ────────────────────────
     Toda mutação que o professor precisa saber passa a gravação por aqui:
     `fn` grava e devolve a promessa, e `Avisos` só acompanha. Desligado (ou
     quando a reserva é de quem está agindo), é `fn()` e mais nada. `avisos`
     não existe quando o store roda no servidor (app/api/_avisos/ocupa.js),
     que nunca grava. */
  function avisando(aviso, fn) {
    return global.Avisos ? global.Avisos.gravar(aviso, fn) : fn();
  }

  /* ── Índice de ocupação e revalidação transacional ────────────────────
     O índice indices/{agrupamentoId} guarda a forma compacta de tudo que
     ocupa aquele agrupamento. A transação relê ESSE documento e revalida a
     disputa de cadeiras antes de gravar — é o que impede duas pessoas de
     gravarem em cima uma da outra depois de as duas passarem na validação
     local.
     `cadeiras` entrou no item em 05/10/2026: as que a reserva segura, ou
     null na reserva integral. Item gravado antes disso não tem o campo, e a
     ausência vale como integral — o mesmo que ele sempre significou. */
  function resumoDaOcupacao(o) {
    return {
      id: o.id, tipo: o.tipo, escopo: o.escopo,
      inicio: o.inicio, fim: o.fim,
      dias: o.dias || null, data: o.data || null,
      vigenciaInicio: o.vigenciaInicio || null, vigenciaFim: o.vigenciaFim || null,
      encerradaEm: o.encerradaEm || null,
      excecoes: (o.excecoes || []).map(function (x) { return x.data; }),
      cadeiras: Array.isArray(o.cadeirasAlocadas) ? o.cadeirasAlocadas.slice() : null
    };
  }

  /* Datas concretas que um item do índice ocupa, já descontadas as exceções
     e o encerramento. */
  function datasDoItem(i) {
    if (i.tipo === 'pontual') return i.data ? [i.data] : [];
    var fim = i.vigenciaFim;
    if (i.encerradaEm) fim = menorISO(fim, C.addDays(i.encerradaEm, -1));
    if (!i.vigenciaInicio || !fim || fim < i.vigenciaInicio) return [];
    var exc = i.excecoes || [];
    return datasDaRegra(i.dias || [], i.vigenciaInicio, fim).filter(function (d) {
      return exc.indexOf(d) === -1;
    });
  }

  /* Grava a reserva pela transação, escolhendo as cadeiras DENTRO dela.
     A escolha feita no cache (`alocarLocal`) entra como preferência: se as
     cadeiras continuam livres no índice relido, ficam; se alguém tomou uma
     delas no meio-tempo, a transação escolhe outras da menor para a maior, e
     só recusa quando não sobra quantidade. É por isso que a alocação muda o
     documento e o item do índice ali dentro, antes do `set`.
       opcoes.fixo — cadeira por cadeira, escolhidas por alguém (o seletor de
       cadeiras): não troca nenhuma, recusa se uma já estiver tomada.
       opcoes.mensagem(res) — texto da recusa para quem chama num contexto
       em que o padrão ("enquanto você escolhia") não faz sentido.
     A reserva integral, anterior a 05/10/2026, continua com a regra de
     antes: o escopo inteiro precisa estar livre. */
  function gravarOcupacaoNaNuvem(o, opcoes) {
    opcoes = opcoes || {};
    var resumo = resumoDaOcupacao(o);
    return N.gravarOcupacao(o.agrupamentoId, o.id, o, function (itens) {
      return validarNaTransacao(o, resumo, itens, opcoes);
    }, resumo, opcoes.agrupamentoAnterior || null);
  }

  /* A conferência que roda DENTRO da transação, contra os itens do índice
     relido: devolve null quando pode gravar (e, na reserva por quantidade,
     já escolheu as cadeiras em `o` e em `resumo`), ou a mensagem do choque.
     Saiu de `gravarOcupacaoNaNuvem` em 30/11/2026 para a transação de várias
     ocupações (o encontro alterado) usar a MESMA regra — uma segunda cópia
     dela divergiria na primeira mudança. */
  function validarNaTransacao(o, resumo, itens, opcoes) {
    opcoes = opcoes || {};
    var checar = estado.parametros.bloquearSobreposicao !== false;
    /* Ambiente sem cadeira: o escopo não tem cadeira nenhuma, então a
       conferência por cadeira passaria sempre. Quem decide é o horário —
       qualquer reserva cruzando nele toma o ambiente. */
    if (escopoSemCadeiras(o.agrupamentoId, o.escopo)) {
      if (!checar || !disputas(o.agrupamentoId, resumo, itens).length) return null;
      return rotuloEscopoCurto(o.agrupamentoId, o.escopo) + ' já está ocupado neste horário. ' +
        'Se a agenda parecia livre, alguém gravou enquanto você preenchia — reveja o horário.';
    }
    if (ehIntegral(o)) {
      if (!checar) return null;
      var todas = alocar(o.agrupamentoId, resumo, itens, {
        fixo: true, preferidas: poolDoEscopo(o.agrupamentoId, o.escopo)
      });
      return todas.ok ? null
        : 'Este horário choca com uma ocupação já registrada neste agrupamento, e esta reserva ' +
          'toma a clínica inteira. Se a agenda parecia livre, alguém gravou enquanto você ' +
          'preenchia — reveja o horário.';
    }
    var res = alocar(o.agrupamentoId, resumo, itens, {
      checar: checar, quantidade: quantidadeDe(o),
      fixo: !!opcoes.fixo, preferidas: o.cadeirasAlocadas
    });
    if (!res.ok) return opcoes.mensagem ? opcoes.mensagem(res) : res.mensagem;
    o.cadeirasAlocadas = res.cadeiras;
    resumo.cadeiras = res.cadeiras.slice();
    return null;
  }

  /* A mesma escolha, feita no cache, para a tela já mostrar as cadeiras no
     instante do clique — o cache é aplicado ANTES da gravação, como em toda
     mutação daqui. A transação confere e, se precisar, corrige. */
  function alocarLocal(o) {
    var res = alocar(o.agrupamentoId, resumoDaOcupacao(o), itensLocais(o.agrupamentoId, o.id), {
      checar: estado.parametros.bloquearSobreposicao !== false,
      quantidade: quantidadeDe(o), preferidas: o.cadeirasAlocadas
    });
    return res.ok ? res.cadeiras
      : poolDoEscopo(o.agrupamentoId, o.escopo).slice(0, quantidadeDe(o));
  }

  /* ── Mutações: agenda ─────────────────────────────────────────────────
     `dados.pular` são as datas que já nascem como exceção — o caminho do
     botão "Criar pulando as datas em conflito". Elas precisam entrar AQUI,
     antes da transação, e não por `cancelarOcorrencia` logo depois:

       · o resumo que vai para o índice é congelado em `gravarOcupacaoNaNuvem`
         com as exceções que a regra tiver NESTE instante. Com a lista vazia,
         a transação revalida contra as mesmas datas em choque que motivaram o
         botão e recusa a gravação — o recurso nunca funcionou;
       · pior, o `cancelarOcorrencia` disparado em seguida grava
         `set({excecoes}, {merge:true})` no mesmo documento e corre com a
         transação. Chegando primeiro, cria em `ocupacoes` um documento só com
         `excecoes` — sem `dias`, sem horário. Esse órfão volta pelo onSnapshot
         e estoura TypeError em `r.dias.indexOf` dentro de `ocorrenciasDoDia`,
         derrubando Agenda, Agora, Painel e Relatórios de todo mundo. */
  /* Quantidade pedida, saneada: inteiro de 1 até a capacidade do escopo. */
  function quantidadeValida(dados) {
    var n = Math.floor(Number(dados.cadeiras) || 0);
    var cap = capacidadeEscopo(dados.agrupamentoId, dados.escopo || 'a');
    /* Pré-clínica: sempre a sala inteira, diga o formulário o que disser. */
    if (escopoInteiro(dados.agrupamentoId, dados.escopo || 'a')) return cap;
    return Math.max(1, Math.min(n || cap, cap));
  }

  /* Recorrente e pontual gravam os mesmos campos de vínculo desde
     05/10/2026: `disciplinaId` (null no "Outros" da pontual), `responsavelId`
     — que a recorrente antes herdava da turma — e `tipoAtividade`, que diz
     se é graduação ou pós. Nenhum vai como `undefined`, que o Firestore
     recusa e derrubaria o registro inteiro no primeiro clique. Sem `titulo`
     nem `turmaId`: título é derivado, turma é texto na descrição. */
  function criarRecorrencia(dados) {
    var agora = C.carimbo();
    var r = {
      id: N.novoId('ocupacoes'), tipo: 'recorrente',
      agrupamentoId: dados.agrupamentoId, escopo: dados.escopo || 'a',
      disciplinaId: dados.disciplinaId || null,
      responsavelId: dados.responsavelId || euId(),
      tipoAtividade: dados.tipoAtividade === 'pos' ? 'pos' : 'graduacao',
      dias: dados.dias.slice().sort(), inicio: dados.inicio, fim: dados.fim,
      cadeirasPedidas: escopoSemCadeiras(dados.agrupamentoId, dados.escopo || 'a') ? null : quantidadeValida(dados),
      /* Desde 14/12/2026 a vigência pode sair do semestre (reserva
         antecipada do semestre seguinte): ela é gravada como veio, e o
         formulário só avisa. O corte que existia aqui recortaria em
         silêncio uma recorrência de 2027 para dentro de 2026. A agenda
         navega sem limite, então nada fica invisível. */
      vigenciaInicio: dados.vigenciaInicio,
      vigenciaFim: dados.vigenciaFim,
      periodoLetivo: periodoDe(dados.vigenciaInicio),
      excecoes: (dados.pular || []).map(function (d) {
        return {
          data: d, motivo: dados.motivoPular || 'Sem cadeira suficiente no lançamento da recorrência',
          registradoPor: euId(), registradoEm: agora
        };
      }),
      encerradaEm: null,
      criadoPor: euId(), criadoEm: agora,
      descricao: String(dados.descricao || '').trim(),
      cor: corDoCriador(dados.cor)
    };
    /* As cadeiras são escolhidas já com as datas puladas fora: é contra as
       datas que de fato acontecem que elas precisam estar livres. */
    r.cadeirasAlocadas = r.cadeirasPedidas ? alocarLocal(r) : null;
    estado.recorrencias.push(r);
    commit();
    persistir(avisando({ evento: 'criada', id: r.id, de: [r.responsavelId] }, function () {
      return gravarOcupacaoNaNuvem(r);
    }), function () {
      estado.recorrencias = estado.recorrencias.filter(function (x) { return x.id !== r.id; });
    });
    return r;
  }

  function criarPontual(dados) {
    /* `pendente`: a faixa extra que a coordenação cria ao editar um PEDIDO
       (turnos separados) nasce pedido também, e não reserva aprovada. */
    var soPedido = precisaAprovacao() || dados.pendente === true;
    var p = {
      id: N.novoId('ocupacoes'), tipo: 'pontual',
      agrupamentoId: dados.agrupamentoId, escopo: dados.escopo || 'a',
      data: dados.data, inicio: dados.inicio, fim: dados.fim,
      tipoAtividade: dados.tipoAtividade,
      descricao: String(dados.descricao || '').trim(),
      cor: corDoCriador(dados.cor),
      disciplinaId: dados.disciplinaId || null, responsavelId: dados.responsavelId,
      cadeirasPedidas: escopoSemCadeiras(dados.agrupamentoId, dados.escopo || 'a') ? null : quantidadeValida(dados),
      excecoes: [],
      situacao: soPedido ? 'pendente' : 'aprovada',
      criadoPor: euId(), criadoEm: C.carimbo()
    };
    /* Pedido não segura cadeira, como não segura horário: as cadeiras dele
       são escolhidas na aprovação, contra a agenda daquele momento. */
    if (!soPedido && p.cadeirasPedidas) p.cadeirasAlocadas = alocarLocal(p);
    estado.pontuais.push(p);
    commit();
    /* Pedido é gravação simples: não reserva nada, logo não passa pela
       transação nem entra no índice. Quem indexa é `aprovarPedido`. */
    persistir(avisando({ evento: 'criada', id: p.id, de: [p.responsavelId] }, function () {
      return soPedido ? N.gravar('ocupacoes', p.id, p) : gravarOcupacaoNaNuvem(p);
    }), function () {
      estado.pontuais = estado.pontuais.filter(function (x) { return x.id !== p.id; });
    });
    return p;
  }

  /* ── Mutações: fila de aprovação ──────────────────────────────────── */
  /* Pedido pendente é filtrado em `ocorrenciasDoDia`, então nunca chega a
     virar ocorrência — a fila precisa do rótulo por outro caminho. Reusa
     `tituloPontual` para a fila e a agenda não divergirem no mesmo pedido. */
  function rotuloPedido(p) {
    return tituloPontual(p);
  }

  /* Rótulo de uma reserva CRUA (o documento), não de ocorrência: a lixeira
     lista documentos, que não passam por `ocorrenciaDeRegra`/`DePontual`.
     Serve os dois tipos. */
  function rotuloReserva(o) {
    if (!o) return '—';
    if (o.tipo === 'pontual') return rotuloPedido(o);
    var d = disciplinaDe(o);
    return rotuloTipoAtividade(nivelDe(o)) + ' · ' + (d ? rotuloDisciplina(d) : 'Sem disciplina');
  }
  function pedidosPendentes() {
    return estado.pontuais.filter(ehPendente).sort(ordemDePedido);
  }
  /* O professor acompanha os próprios pedidos, recusados incluídos: recusa
     sem retorno visível para quem pediu é pior do que recusa. */
  function meusPedidos() {
    var eu = euId();
    return estado.pontuais.filter(function (p) {
      return situacaoDe(p) !== 'aprovada' && (p.responsavelId === eu || p.criadoPor === eu);
    }).sort(ordemDePedido);
  }
  function ordemDePedido(a, b) {
    return String(a.data).localeCompare(String(b.data)) || C.toMin(a.inicio) - C.toMin(b.inicio);
  }

  /* Aprovar é o instante em que o pedido passa a reservar de verdade: é aqui
     que ele entra na transação e no índice, que as cadeiras dele são
     escolhidas, e aqui que a falta de cadeira pode barrar. Devolve promessa
     porque a coordenação precisa saber se passou — se dois pedidos disputam
     as mesmas cadeiras, o segundo falha e o motivo aparece.
     Pedido gravado antes de 05/10/2026 não tem quantidade e é aprovado como
     era pedido: a clínica inteira. */
  function aprovarPedido(id) {
    var p = porId(estado.pontuais, id);
    if (!p || !ehPendente(p)) return global.Promise.resolve({ ok: false, mensagem: 'Pedido não está pendente.' });
    var antes = {
      situacao: p.situacao, decididoPor: p.decididoPor, decididoEm: p.decididoEm,
      cadeirasAlocadas: p.cadeirasAlocadas, cadeirasPedidas: p.cadeirasPedidas
    };
    /* Pedido de pré-clínica com quantidade parcial (anterior a 05/11/2026)
       é aprovado como a sala inteira, que é a única forma de reservá-la. */
    if (p.cadeirasPedidas && escopoInteiro(p.agrupamentoId, p.escopo)) {
      p.cadeirasPedidas = capacidadeEscopo(p.agrupamentoId, p.escopo);
    }
    p.situacao = 'aprovada';
    p.decididoPor = euId();
    p.decididoEm = C.carimbo();
    if (!ehIntegral(p)) p.cadeirasAlocadas = alocarLocal(p);
    commit();
    return persistir(avisando({ evento: 'aprovada', id: p.id, de: [responsavelDe(p)] }, function () {
      return gravarOcupacaoNaNuvem(p);
    }), function () {
      Object.keys(antes).forEach(function (k) {
        if (antes[k] === undefined) delete p[k]; else p[k] = antes[k];
      });
    });
  }

  /* Recusa não toca o índice: o pedido nunca esteve lá. O motivo é opcional,
     e vai como string vazia quando não houver — nunca undefined, que o
     Firestore recusa. */
  function recusarPedido(id, motivo) {
    var p = porId(estado.pontuais, id);
    if (!p || !ehPendente(p)) return global.Promise.resolve({ ok: false, mensagem: 'Pedido não está pendente.' });
    var antes = {
      situacao: p.situacao, motivoRecusa: p.motivoRecusa,
      decididoPor: p.decididoPor, decididoEm: p.decididoEm
    };
    p.situacao = 'recusada';
    p.motivoRecusa = String(motivo || '').trim();
    p.decididoPor = euId();
    p.decididoEm = C.carimbo();
    commit();
    return persistir(avisando({ evento: 'recusada', id: p.id, de: [responsavelDe(p)] }, function () {
      return N.gravar('ocupacoes', p.id, {
        situacao: p.situacao, motivoRecusa: p.motivoRecusa,
        decididoPor: p.decididoPor, decididoEm: p.decididoEm
      });
    }), function () {
      Object.keys(antes).forEach(function (k) { p[k] = antes[k]; });
    });
  }

  /* Quem pediu pode retirar o próprio pedido enquanto ninguém decidiu —
     sem isto, um pedido feito por engano só sairia pela recusa da
     coordenação, e a pessoa ficaria esperando por um erro dela mesma. */
  function retirarPedido(id) {
    var p = porId(estado.pontuais, id);
    if (!p || !ehPendente(p)) return global.Promise.resolve({ ok: false });
    var eu = euId();
    if (p.responsavelId !== eu && p.criadoPor !== eu && !pode('agenda.aprovar')) {
      return global.Promise.resolve({ ok: false, mensagem: 'Este pedido é de outra pessoa.' });
    }
    estado.pontuais = estado.pontuais.filter(function (x) { return x.id !== id; });
    commit();
    return persistir(N.apagar('ocupacoes', id), function () { estado.pontuais.push(p); });
  }

  /* `atualizarRecorrencia` e `atualizarPontual` saíram em 05/10/2026: nunca
     tiveram botão, e ainda gravavam `turmaId`. O que se edita numa reserva
     hoje são as cadeiras, por aqui — com a lista escolhida pela pessoa.

     Troca as cadeiras de uma reserva aprovada pela lista escolhida, cadeira
     por cadeira (`fixo`): se uma delas foi tomada enquanto a pessoa
     escolhia, recusa em vez de trocar por outra que ela não viu. A
     quantidade passa a ser o tamanho da lista. Vale para TODAS as datas da
     reserva, porque a alocação é uma só.
     Na reserva integral é aqui que ela deixa de ser integral: ganha lista e
     quantidade, e o resto da clínica fica livre para outras. */
  function alterarCadeiras(id, lista) {
    var o = porId(estado.recorrencias, id) || porId(estado.pontuais, id);
    if (!o) return global.Promise.resolve({ ok: false, mensagem: 'Reserva não encontrada.' });
    var limpa = [];
    (lista || []).forEach(function (n) {
      n = Number(n);
      if (n > 0 && limpa.indexOf(n) === -1) limpa.push(n);
    });
    if (!limpa.length) return global.Promise.resolve({ ok: false, mensagem: 'Escolha ao menos uma cadeira.' });
    var antes = { cadeirasAlocadas: o.cadeirasAlocadas, cadeirasPedidas: o.cadeirasPedidas };
    o.cadeirasAlocadas = limpa.sort(numeroCrescente);
    o.cadeirasPedidas = limpa.length;
    commit();
    return persistir(avisando({ evento: 'cadeiras', id: o.id, antes: true, de: [responsavelDe(o)] }, function () {
      return gravarOcupacaoNaNuvem(o, { fixo: true });
    }), function () {
      Object.keys(antes).forEach(function (k) {
        if (antes[k] === undefined) delete o[k]; else o[k] = antes[k];
      });
    });
  }

  /* ── Edição pela coordenação (29/10/2026) ─────────────────────────────
     `agenda.editar`: a coordenação corrige QUALQUER reserva — recorrente ou
     pontual, passada, em curso ou futura, pedido ainda pendente incluído.
     Muda onde, quando, quantas cadeiras, disciplina, professor e
     descrição; o tipo (recorrente/pontual) fica, porque trocar de tipo é
     outra reserva.

     Passa pela MESMA transação da criação: as cadeiras que a reserva já
     tinha entram como preferência e ficam se continuarem livres no novo
     horário; senão a transação escolhe outras, e recusa só quando falta
     quantidade (ou, no ambiente sem cadeira, quando o horário está tomado).
     Mudou de agrupamento, a entrada do índice antigo sai na mesma transação
     (`agrupamentoAnterior`) — sem isso ela ficaria lá segurando o horário
     de antes, o fantasma de `removerOcupacao`.

     `turmaId` é zerado: o formulário já traz a disciplina, o professor e a
     turma (na descrição) resolvidos pelo legado, e o que se grava passa a
     ser a forma nova. Exceções, encerramento, situação e os nomes anotados
     nas cadeiras não mudam. */
  /* As cadeiras que a reserva já tinha vêm primeiro, completadas pelas
     menores livres; `alocar` confere e, se alguma foi tomada no novo
     horário, escolhe de novo da menor para a maior. É a escolha do cache —
     a transação confere de novo contra o índice. */
  function escolherComPreferencia(o, tinha, qtd) {
    var opc = { checar: estado.parametros.bloquearSobreposicao !== false, quantidade: qtd };
    var itens = itensLocais(o.agrupamentoId, o.id), resumo = resumoDaOcupacao(o);
    var base = alocar(o.agrupamentoId, resumo, itens, opc);
    var pref = (tinha || []).slice(0, qtd);
    (base.ok ? base.cadeiras : []).forEach(function (n) {
      if (pref.length < qtd && pref.indexOf(n) === -1) pref.push(n);
    });
    opc.preferidas = pref;
    var res = alocar(o.agrupamentoId, resumo, itens, opc);
    return res.ok ? res.cadeiras : poolDoEscopo(o.agrupamentoId, o.escopo).slice(0, qtd);
  }

  var CAMPOS_EDITAVEIS = ['agrupamentoId', 'escopo', 'disciplinaId', 'responsavelId', 'tipoAtividade',
    'descricao', 'inicio', 'fim', 'data', 'dias', 'vigenciaInicio', 'vigenciaFim',
    'cadeirasPedidas', 'cadeirasAlocadas', 'turmaId', 'editadoPor', 'editadoEm', 'cor'];
  function editarReserva(id, dados) {
    if (!pode('agenda.editar')) {
      return global.Promise.resolve({ ok: false, mensagem: 'Somente a coordenação edita reservas.' });
    }
    var o = reservaPorId(id);
    if (!o) return global.Promise.resolve({ ok: false, mensagem: 'Reserva não encontrada.' });
    var antes = {};
    CAMPOS_EDITAVEIS.forEach(function (k) { antes[k] = o[k]; });
    var agAntes = o.agrupamentoId, escAntes = o.escopo, respAntes = responsavelDe(o);

    o.agrupamentoId = dados.agrupamentoId;
    o.escopo = dados.escopo || 'a';
    o.disciplinaId = dados.disciplinaId || null;
    o.responsavelId = dados.responsavelId || responsavelDe(o) || euId();
    o.tipoAtividade = dados.tipoAtividade === 'pos' ? 'pos' : 'graduacao';
    o.descricao = String(dados.descricao || '').trim();
    /* null, e não ausente: a gravação é `merge`, e "voltar ao automático"
       precisa apagar a cor que estava lá. */
    o.cor = corValida(dados.cor);
    o.inicio = dados.inicio;
    o.fim = dados.fim;
    if (o.tipo === 'pontual') {
      o.data = dados.data;
    } else {
      o.dias = (dados.dias || []).slice().sort();
      o.vigenciaInicio = dados.vigenciaInicio;
      o.vigenciaFim = dados.vigenciaFim;
      o.periodoLetivo = periodoDe(dados.vigenciaInicio);
    }
    o.turmaId = null;
    o.editadoPor = euId();
    o.editadoEm = C.carimbo();

    var pedido = o.tipo === 'pontual' && situacaoDe(o) !== 'aprovada';
    if (escopoSemCadeiras(o.agrupamentoId, o.escopo)) {
      /* null, e não ausente: a gravação é `merge`, e o campo antigo ficaria. */
      o.cadeirasPedidas = null;
      o.cadeirasAlocadas = null;
    } else {
      var qtd = quantidadeValida(dados);
      o.cadeirasPedidas = qtd;
      /* Sem lista ainda: com ela, `quantidadeDe` leria o tamanho da lista
         ANTIGA, e pedir 10 numa reserva de 8 continuava alocando 8. */
      o.cadeirasAlocadas = null;
      if (!pedido) {
        var mesmoLugar = agAntes === o.agrupamentoId && escAntes === o.escopo;
        o.cadeirasAlocadas = escolherComPreferencia(o,
          mesmoLugar && Array.isArray(antes.cadeirasAlocadas) ? antes.cadeirasAlocadas : [], qtd);
      }
    }
    commit();

    var indexavel = !estaExcluida(o) && !pedido;
    /* Trocou de professor, os dois são avisados: quem entrou e quem saiu. */
    return persistir(avisando({
      evento: 'editada', id: o.id, antes: true, de: [respAntes, responsavelDe(o)]
    }, function () {
      return indexavel
        ? gravarOcupacaoNaNuvem(o, { agrupamentoAnterior: agAntes !== o.agrupamentoId ? agAntes : null })
        : N.gravar('ocupacoes', o.id, o);
    }), function () {
      CAMPOS_EDITAVEIS.forEach(function (k) {
        if (antes[k] === undefined) delete o[k]; else o[k] = antes[k];
      });
    });
  }

  /* Cancela uma ocorrência: vira exceção na recorrência, ou some se for
     pontual. Quem pode cancelar o quê é decidido pela matriz de acesso. */
  function cancelarOcorrencia(o, motivo) {
    if (o.origem === 'recorrente') {
      var r = porId(estado.recorrencias, o.origemId);
      if (!r) return;
      r.excecoes.push({
        data: o.data, motivo: motivo || 'Sem motivo informado',
        registradoPor: euId(), registradoEm: C.carimbo()
      });
      commit();
      persistir(avisando({ evento: 'cancelada', id: r.id, data: o.data, de: [responsavelDe(r)] }, function () {
        return N.gravar('ocupacoes', r.id, { excecoes: r.excecoes })
          .then(function () { return N.atualizarIndice(r.agrupamentoId, r.id, resumoDaOcupacao(r)); });
      }), function () {
        r.excecoes = r.excecoes.filter(function (x) { return x.data !== o.data; });
      });
    } else {
      var p = porId(estado.pontuais, o.origemId);
      if (!p) return;
      if (p.origemRecorrenciaId && cancelarEncontroAlterado(p, motivo)) { limparAtribuicoes(o.chave); return; }
      estado.pontuais = estado.pontuais.filter(function (x) { return x.id !== o.origemId; });
      commit();
      persistir(avisando({ evento: 'cancelada', id: p.id, antes: true, de: [responsavelDe(p)] }, function () {
        return N.removerOcupacao(p.agrupamentoId, p.id);
      }), function () {
        estado.pontuais.push(p);
      });
    }
    limparAtribuicoes(o.chave);
  }

  /* Encerrar leva para a lixeira, na mesma transação, os encontros
     alterados das datas a partir do encerramento: a recorrência não tem
     mais encontro ali, e o encontro alterado era um deles. Ficam
     recuperáveis um a um na aba Excluídas. Sem encontro alterado, o caminho
     é o de sempre. */
  function encerrarRecorrencia(id, data) {
    var r = porId(estado.recorrencias, id);
    if (!r) return;
    var antes = r.encerradaEm;
    r.encerradaEm = data || C.hojeISO();
    var filhos = encontrosAlteradosDe(r).filter(function (p) {
      return !estaExcluida(p) && p.dataOriginal >= r.encerradaEm;
    });
    var marca = {
      excluidaEm: C.carimbo(), excluidaPor: euId(),
      motivoExclusao: 'Recorrência encerrada a partir de ' + C.fmtDiaAno(r.encerradaEm)
    };
    var desfazerFilhos = marcarExclusao(filhos, marca);
    commit();
    persistir(avisando({ evento: 'encerrada', id: id, de: [responsavelDe(r)] }, function () {
      if (!filhos.length) {
        return N.gravar('ocupacoes', id, { encerradaEm: r.encerradaEm })
          .then(function () { return N.atualizarIndice(r.agrupamentoId, id, resumoDaOcupacao(r)); });
      }
      return N.transacaoOcupacoes({
        indices: [r.agrupamentoId].concat(filhos.map(function (p) { return p.agrupamentoId; })),
        ocupacoes: [r.id].concat(filhos.map(function (p) { return p.id; }))
      }, function (lido) {
        var doc = lido.ocupacoes[r.id];
        if (!doc) return 'A recorrência não existe mais.';
        var plano = planoDeExclusao(lido, filhos, marca, [r.id]);
        plano.gravar[r.id] = { encerradaEm: r.encerradaEm };
        if (!estaExcluida(doc)) {
          plano.indices[r.agrupamentoId] = plano.indices[r.agrupamentoId]
            .concat([resumoDaOcupacao(juntarCampos(doc, { encerradaEm: r.encerradaEm }))]);
        }
        return plano;
      });
    }), function () { r.encerradaEm = antes; desfazerFilhos(); });
  }

  /* Campos de `extra` por cima de uma cópia rasa de `o`. */
  function juntarCampos(o, extra) {
    var c = {};
    Object.keys(o || {}).forEach(function (k) { c[k] = o[k]; });
    Object.keys(extra || {}).forEach(function (k) { c[k] = extra[k]; });
    return c;
  }
  /* Marca de exclusão nos encontros alterados, no cache; devolve quem desfaz. */
  function marcarExclusao(lista, marca) {
    var antes = lista.map(function (p) {
      return { p: p, excluidaEm: p.excluidaEm, excluidaPor: p.excluidaPor, motivoExclusao: p.motivoExclusao };
    });
    lista.forEach(function (p) {
      p.excluidaEm = marca.excluidaEm; p.excluidaPor = marca.excluidaPor; p.motivoExclusao = marca.motivoExclusao;
    });
    return function () {
      antes.forEach(function (a) {
        a.p.excluidaEm = a.excluidaEm; a.p.excluidaPor = a.excluidaPor; a.p.motivoExclusao = a.motivoExclusao;
      });
    };
  }
  /* O plano da transação que tira do índice os `ids` e os encontros
     alterados, e marca os encontros como excluídos. Só marca o encontro que
     o banco ainda tem: `set` com merge num documento que sumiu criaria um
     órfão só com a marca. */
  function planoDeExclusao(lido, filhos, marca, ids) {
    var fora = {};
    (ids || []).forEach(function (id) { fora[id] = true; });
    filhos.forEach(function (p) { fora[p.id] = true; });
    var indices = {};
    Object.keys(lido.indices).forEach(function (ag) {
      indices[ag] = lido.indices[ag].filter(function (i) { return !fora[i.id]; });
    });
    var gravar = {};
    filhos.forEach(function (p) {
      if (lido.ocupacoes[p.id]) gravar[p.id] = marca;
    });
    return { gravar: gravar, indices: indices };
  }

  /* Substituiu o antigo `excluirRecorrencia`, que apagava o documento de vez
     e nunca foi ligado a botão nenhum. Serve recorrência e pontual: a marca
     e a saída do índice são as mesmas nos dois casos.
     Nem as cadeiras alocadas nem os nomes registrados nelas são limpos — é
     isso que faz a recuperação devolver a reserva como ela era. */
  /* Recorrência com encontro alterado: os encontros alterados vão JUNTO,
     na mesma transação e com a MESMA marca de exclusão — é por ela que a
     recuperação sabe quais trazer de volta, e que a lixeira não os lista à
     parte. Excluir a recorrência e deixar o encontro alterado na agenda
     deixaria uma aula de semestre "excluída" acontecendo numa segunda. */
  function excluirReserva(id, motivo) {
    var o = porId(estado.recorrencias, id) || porId(estado.pontuais, id);
    if (!o) return global.Promise.resolve({ ok: false, mensagem: 'Reserva não encontrada.' });
    if (estaExcluida(o)) return global.Promise.resolve({ ok: false, mensagem: 'Reserva já está excluída.' });
    var antes = {
      excluidaEm: o.excluidaEm, excluidaPor: o.excluidaPor, motivoExclusao: o.motivoExclusao
    };
    o.excluidaEm = C.carimbo();
    o.excluidaPor = euId();
    o.motivoExclusao = String(motivo || '').trim();
    var marca = { excluidaEm: o.excluidaEm, excluidaPor: o.excluidaPor, motivoExclusao: o.motivoExclusao };
    var filhos = o.tipo === 'recorrente'
      ? encontrosAlteradosDe(o).filter(function (p) { return !estaExcluida(p); }) : [];
    var desfazerFilhos = marcarExclusao(filhos, marca);
    commit();
    return persistir(avisando({ evento: 'excluida', id: o.id, de: [responsavelDe(o)] }, function () {
      if (!filhos.length) return N.desindexarOcupacao(o.agrupamentoId, o.id, marca);
      return N.transacaoOcupacoes({
        indices: [o.agrupamentoId].concat(filhos.map(function (p) { return p.agrupamentoId; })),
        ocupacoes: [o.id].concat(filhos.map(function (p) { return p.id; }))
      }, function (lido) {
        if (!lido.ocupacoes[o.id]) return 'A recorrência não existe mais.';
        var plano = planoDeExclusao(lido, filhos, marca, [o.id]);
        plano.gravar[o.id] = marca;
        return plano;
      });
    }), function () {
      Object.keys(antes).forEach(function (k) { o[k] = antes[k]; });
      desfazerFilhos();
    });
  }

  /* Recuperar reindexa pela transação, e PODE FALHAR: enquanto a reserva
     estava na lixeira as cadeiras dela estavam livres, e alguém pode ter
     ocupado. Se as mesmas cadeiras não estiverem mais livres, a transação
     escolhe outras na mesma quantidade; falha só quando não sobra
     quantidade — o contrário seria criar duas reservas na mesma cadeira
     pelas costas da validação. `valor.realocada` avisa quem chamou que as
     cadeiras mudaram.
     Pedido que ainda não foi aprovado volta sem indexar, como nasceu. */
  /* Recorrência que foi para a lixeira com encontros alterados: eles voltam
     DEPOIS dela, um por vez e cada um pela própria transação — o mesmo
     caminho de qualquer reserva recuperada, sem e-mail à parte (o aviso da
     recorrência já diz que ela voltou). O que não couber fica na lixeira, e
     `valor.encontros` diz quantos voltaram e quais ficaram. */
  function recuperarReserva(id) { return recuperar(id, true); }
  function recuperar(id, avisar) {
    var o = porId(estado.recorrencias, id) || porId(estado.pontuais, id);
    if (!o) return global.Promise.resolve({ ok: false, mensagem: 'Reserva não encontrada.' });
    if (!estaExcluida(o)) return global.Promise.resolve({ ok: false, mensagem: 'Reserva não está excluída.' });
    var filhos = o.tipo === 'recorrente' ? encontrosAlteradosDe(o).filter(function (p) {
      return estaExcluida(p) && p.excluidaEm === o.excluidaEm;
    }) : [];
    var antes = {
      excluidaEm: o.excluidaEm, excluidaPor: o.excluidaPor, motivoExclusao: o.motivoExclusao,
      cadeirasAlocadas: o.cadeirasAlocadas
    };
    var tinha = textoCadeiras(cadeirasDe(o));
    o.excluidaEm = null;
    o.excluidaPor = null;
    o.motivoExclusao = '';
    var indexavel = !(o.tipo === 'pontual' && situacaoDe(o) !== 'aprovada');
    if (indexavel && !ehIntegral(o)) o.cadeirasAlocadas = alocarLocal(o);
    commit();
    function gravacao() { return indexavel ? gravarOcupacaoNaNuvem(o) : N.gravar('ocupacoes', o.id, o); }
    return persistir(
      avisar ? avisando({ evento: 'recuperada', id: o.id, antes: true, de: [responsavelDe(o)] }, gravacao) : gravacao(),
      function () {
        Object.keys(antes).forEach(function (k) {
          if (antes[k] === undefined) delete o[k]; else o[k] = antes[k];
        });
      }
    ).then(function (r) {
      if (r.ok) r.realocada = textoCadeiras(cadeirasDe(o)) !== tinha;
      if (!r.ok || !filhos.length) return r;
      var voltaram = 0, ficaram = [];
      return filhos.reduce(function (cadeia, p) {
        return cadeia.then(function () {
          return recuperar(p.id, false).then(function (rp) {
            if (rp.ok) voltaram++; else ficaram.push(p);
          });
        });
      }, global.Promise.resolve()).then(function () {
        r.encontros = { voltaram: voltaram, ficaram: ficaram };
        return r;
      });
    });
  }

  /* Devolver uma data à recorrência passa pela transação, com as cadeiras
     que ela já tem (`fixo`): naquela data alguém pode ter reservado as
     mesmas cadeiras depois do cancelamento, e o encontro não pode voltar por
     cima. Antes de 05/10/2026 a restauração gravava direto, sem conferir
     nada. Devolve promessa, para a tela saber se voltou. */
  function restaurarExcecao(regraId, data) {
    var r = porId(estado.recorrencias, regraId);
    if (!r) return global.Promise.resolve({ ok: false });
    /* Data ALTERADA não se restaura tirando só a exceção: a pontual do
       encontro ficaria, e o encontro apareceria duas vezes. */
    var ex = excecaoEm(r, data);
    if (ex && ex.alteradaPara) return desfazerAlteracao(regraId, data);
    var antes = r.excecoes.slice();
    r.excecoes = r.excecoes.filter(function (e) { return e.data !== data; });
    commit();
    return persistir(avisando({ evento: 'restaurada', id: r.id, data: data, de: [responsavelDe(r)] }, function () {
      return gravarOcupacaoNaNuvem(r, {
        fixo: true,
        mensagem: function (res) {
          return 'O encontro de ' + C.fmtDia(data) + ' não pode voltar: depois do cancelamento, ' +
            (res.presas && res.presas.length
              ? (res.presas.length === 1 ? 'a cadeira ' + res.presas[0] + ' foi reservada'
                : 'as cadeiras ' + C.faixasNumeros(res.presas) + ' foram reservadas')
              : 'as cadeiras dela foram reservadas') + ' por outra ocupação nesse horário.';
        }
      });
    }), function () { r.excecoes = antes; });
  }

  /* ── Editar UM encontro da recorrência (30/11/2026) ───────────────────
     Pedido da coordenação: "editar apenas um dia de uma recorrência" — a
     aula de segunda que começa mais cedo, sem cancelar e lançar pontual à
     mão. Ver o comentário de `excecaoEm` para o desenho.

     `dados` é o que o formulário de edição manda (lugar, horário, data,
     quantidade, disciplina, professor, tipo, descrição, cor). As cadeiras
     que a recorrência tem entram como preferência, como em `editarReserva`,
     e a transação confere contra o índice relido — com a recorrência JÁ com
     a exceção naquela data, senão o encontro novo disputaria cadeira com o
     próprio encontro que ele substitui. Faltando cadeira, nada é gravado:
     nem a exceção, nem a pontual. */
  function editarEncontro(regraId, data, dados) {
    if (!pode('agenda.editar')) {
      return global.Promise.resolve({ ok: false, mensagem: 'Somente a coordenação edita encontros.' });
    }
    var r = porId(estado.recorrencias, regraId);
    if (!r || estaExcluida(r)) return global.Promise.resolve({ ok: false, mensagem: 'Recorrência não encontrada.' });
    if (!ocorreEm(r, data)) {
      return global.Promise.resolve({ ok: false,
        mensagem: 'A recorrência não tem encontro em ' + C.fmtDiaAno(data) + ': ele já foi cancelado ou alterado.' });
    }
    var agora = C.carimbo();
    var p = {
      id: N.novoId('ocupacoes'), tipo: 'pontual',
      agrupamentoId: dados.agrupamentoId, escopo: dados.escopo || 'a',
      data: C.dataValida(dados.data) ? dados.data : data, inicio: dados.inicio, fim: dados.fim,
      tipoAtividade: dados.tipoAtividade === 'pos' ? 'pos' : 'graduacao',
      descricao: String(dados.descricao || '').trim(),
      cor: corValida(dados.cor),
      disciplinaId: dados.disciplinaId || null,
      responsavelId: dados.responsavelId || responsavelDe(r) || euId(),
      cadeirasPedidas: null, cadeirasAlocadas: null,
      excecoes: [], situacao: 'aprovada',
      origemRecorrenciaId: r.id, dataOriginal: data,
      criadoPor: euId(), criadoEm: agora
    };
    var excecao = {
      data: data, motivo: 'Encontro alterado', registradoPor: euId(), registradoEm: agora, alteradaPara: p.id
    };
    /* A exceção entra no cache ANTES da escolha das cadeiras: é ela que solta
       as cadeiras da recorrência naquela data. */
    r.excecoes.push(excecao);
    if (!escopoSemCadeiras(p.agrupamentoId, p.escopo)) {
      var qtd = quantidadeValida(dados);
      p.cadeirasPedidas = qtd;
      var mesmoLugar = r.agrupamentoId === p.agrupamentoId && r.escopo === p.escopo;
      p.cadeirasAlocadas = escolherComPreferencia(p,
        mesmoLugar && Array.isArray(r.cadeirasAlocadas) ? r.cadeirasAlocadas : [], qtd);
    }
    estado.pontuais.push(p);
    commit();

    var agR = r.agrupamentoId, agP = p.agrupamentoId;
    return persistir(avisando({
      evento: 'encontro', id: p.id, de: [responsavelDe(r), p.responsavelId]
    }, function () {
      return N.transacaoOcupacoes({ indices: [agR, agP], ocupacoes: [r.id] }, function (lido) {
        var doc = lido.ocupacoes[r.id];
        if (!doc || estaExcluida(doc)) {
          return 'A recorrência saiu da agenda enquanto você editava o encontro. Nada foi gravado.';
        }
        if (!ocorreEm(doc, data)) {
          return 'O encontro de ' + C.fmtDia(data) + ' foi cancelado ou alterado por outra pessoa enquanto ' +
            'você editava. Nada foi gravado.';
        }
        var exc = (doc.excecoes || []).concat([excecao]);
        var resumoR = resumoDaOcupacao(juntarCampos(doc, { excecoes: exc }));
        var itensR = lido.indices[agR].filter(function (i) { return i.id !== r.id && i.id !== p.id; })
          .concat([resumoR]);
        var itensP = agP === agR ? itensR : lido.indices[agP].filter(function (i) { return i.id !== p.id; });
        var resumoP = resumoDaOcupacao(p);
        var choque = validarNaTransacao(p, resumoP, itensP);
        if (choque) return 'O encontro não foi alterado. ' + choque;
        var indices = {};
        indices[agR] = itensR;
        indices[agP] = itensP.concat([resumoP]);
        var gravar = {};
        gravar[r.id] = { excecoes: exc };
        gravar[p.id] = p;
        return { gravar: gravar, indices: indices };
      });
    }), function () {
      r.excecoes = r.excecoes.filter(function (x) { return x !== excecao; });
      estado.pontuais = estado.pontuais.filter(function (x) { return x.id !== p.id; });
    }).then(function (res) {
      if (res.ok) res.encontro = p;
      return res;
    });
  }

  /* Desfazer: o encontro volta ao horário da recorrência. A pontual sai e a
     exceção sai, juntas; a recorrência é reconferida com as cadeiras que já
     tem (`fixo`), porque naquela data alguém pode ter reservado as mesmas
     depois da alteração — e aí nada muda e a mensagem diz por quê. Vale
     também quando a pontual já não existe ou está na lixeira. */
  function desfazerAlteracao(regraId, data) {
    if (!pode('agenda.editar')) {
      return global.Promise.resolve({ ok: false, mensagem: 'Somente a coordenação desfaz a alteração de um encontro.' });
    }
    var r = porId(estado.recorrencias, regraId);
    var ex = excecaoEm(r, data);
    if (!r || !ex || !ex.alteradaPara) return global.Promise.resolve({ ok: false, mensagem: 'Este encontro não está alterado.' });
    var pid = ex.alteradaPara;
    var p = porId(estado.pontuais, pid);
    var agR = r.agrupamentoId, agP = p ? p.agrupamentoId : null;
    var antesExc = r.excecoes.slice();
    r.excecoes = r.excecoes.filter(function (x) { return x !== ex; });
    if (p) estado.pontuais = estado.pontuais.filter(function (x) { return x !== p; });
    commit();
    var recarregue = 'O encontro de ' + C.fmtDia(data) + ' mudou enquanto você desfazia — recarregue a página e confira.';
    return persistir(avisando({
      evento: 'restaurada', id: r.id, data: data, de: [responsavelDe(r), p ? responsavelDe(p) : null]
    }, function () {
      return N.transacaoOcupacoes({ indices: [agR, agP], ocupacoes: [r.id, pid] }, function (lido) {
        var doc = lido.ocupacoes[r.id];
        if (!doc || estaExcluida(doc)) return 'A recorrência não está mais na agenda.';
        var exServ = excecaoEm(doc, data);
        if (!exServ || exServ.alteradaPara !== pid) return recarregue;
        var pDoc = lido.ocupacoes[pid];
        if (pDoc && pDoc.agrupamentoId !== agP) return recarregue;
        var exc = (doc.excecoes || []).filter(function (x) { return !(x && x.data === data); });
        var regra = juntarCampos(doc, { excecoes: exc });
        var resumoR = resumoDaOcupacao(regra);
        var itensR = lido.indices[agR].filter(function (i) { return i.id !== r.id && i.id !== pid; });
        var choque = validarNaTransacao(regra, resumoR, itensR, {
          fixo: true,
          mensagem: function (res) {
            return 'O encontro de ' + C.fmtDia(data) + ' não pode voltar ao horário da recorrência: depois da ' +
              'alteração, ' + (res.presas && res.presas.length
                ? (res.presas.length === 1 ? 'a cadeira ' + res.presas[0] + ' foi reservada'
                  : 'as cadeiras ' + C.faixasNumeros(res.presas) + ' foram reservadas')
                : 'as cadeiras dela foram reservadas') + ' por outra ocupação nesse horário. Ele continua alterado.';
          }
        });
        if (choque) {
          return choque.indexOf('O encontro de') === 0 ? choque
            : 'O encontro de ' + C.fmtDia(data) + ' não pode voltar ao horário da recorrência. ' + choque;
        }
        var indices = {};
        indices[agR] = itensR.concat([resumoR]);
        if (agP && agP !== agR) indices[agP] = lido.indices[agP].filter(function (i) { return i.id !== pid; });
        var gravar = {};
        gravar[r.id] = { excecoes: exc };
        return { gravar: gravar, apagar: pDoc ? [pid] : [], indices: indices };
      });
    }), function () {
      r.excecoes = antesExc;
      if (p && estado.pontuais.indexOf(p) === -1) estado.pontuais.push(p);
    }).then(function (res) {
      if (res.ok) limparAtribuicoes('p:' + pid);
      return res;
    });
  }

  /* Cancelar o encontro alterado: a pontual sai e a exceção da recorrência
     deixa de ser "alterado" e vira um cancelamento comum, com o motivo —
     as duas coisas juntas. Devolve false quando o vínculo já não existe
     (exceção sumida ou apontando para outra pontual): aí quem chamou
     cancela como uma pontual qualquer. */
  function cancelarEncontroAlterado(p, motivo) {
    var r = porId(estado.recorrencias, p.origemRecorrenciaId);
    var data = p.dataOriginal;
    var ex = r ? excecaoEm(r, data) : null;
    if (!ex || ex.alteradaPara !== p.id) return false;
    var novo = {
      data: data, motivo: String(motivo || '').trim() || 'Sem motivo informado',
      registradoPor: euId(), registradoEm: C.carimbo()
    };
    var antesExc = r.excecoes.slice();
    r.excecoes = r.excecoes.map(function (x) { return x === ex ? novo : x; });
    estado.pontuais = estado.pontuais.filter(function (x) { return x !== p; });
    commit();
    persistir(avisando({
      evento: 'cancelada', id: r.id, data: data, de: [responsavelDe(r), responsavelDe(p)]
    }, function () {
      return N.transacaoOcupacoes({ indices: [p.agrupamentoId], ocupacoes: [r.id, p.id] }, function (lido) {
        var doc = lido.ocupacoes[r.id];
        var gravar = {};
        if (doc) {
          gravar[r.id] = {
            excecoes: (doc.excecoes || []).map(function (x) {
              return x && x.data === data && x.alteradaPara === p.id ? novo : x;
            })
          };
        }
        var indices = {};
        indices[p.agrupamentoId] = lido.indices[p.agrupamentoId].filter(function (i) { return i.id !== p.id; });
        return { gravar: gravar, apagar: lido.ocupacoes[p.id] ? [p.id] : [], indices: indices };
      });
    }), function () {
      r.excecoes = antesExc;
      if (estado.pontuais.indexOf(p) === -1) estado.pontuais.push(p);
    });
    return true;
  }

  /* ── Mutações: nome na cadeira ────────────────────────────────────────
     `atribuicoes` deixou de medir ocupação em 05/10/2026: a cadeira alocada
     JÁ é a cadeira ocupada, marcada pelo sistema. O que sobrou do registro
     antigo é o NOME de quem está na cadeira naquele encontro — opcional, e
     só uma anotação do professor. A coleção e o formato são os mesmos, então
     o nome registrado antes da mudança continua aparecendo. */
  function atribuicoesDa(chave) {
    return estado.atribuicoes.filter(function (a) { return a.chave === chave; });
  }
  function atribuicaoDaCadeira(chave, numero) {
    var l = atribuicoesDa(chave);
    for (var i = 0; i < l.length; i++) if (l[i].cadeira === numero) return l[i];
    return null;
  }
  /* Quem está na cadeira: aluno cadastrado (registro antigo), nome escrito à
     mão, ou nada — marcar a cadeira como ocupada sem dizer quem é um uso
     legítimo, então a ausência de nome não é falta de dado. */
  function nomeNaCadeira(a) {
    if (!a) return '—';
    var al = a.alunoId ? aluno(a.alunoId) : null;
    if (al) return al.nome;
    return a.nome || 'sem identificação';
  }

  function limparAtribuicoes(chave) {
    var alvo = atribuicoesDa(chave);
    if (!alvo.length) return;
    estado.atribuicoes = estado.atribuicoes.filter(function (a) { return a.chave !== chave; });
    commit();
    persistir(N.apagarVarios('atribuicoes', alvo.map(function (a) { return a.id; })));
  }

  /* Escreve, troca ou apaga o nome numa cadeira de uma OCORRÊNCIA (`o` tem
     `chave`). Nome vazio apaga a anotação.
     A clínica sai do número DENTRO DO ESCOPO DA OCUPAÇÃO, nunca do polo
     inteiro: a cadeira 5 de uma ocupação na Pré-clínica maior é a 5 dela, e
     não a 5 da Clínica 1 — dentro de um escopo o número é único, porque duas
     clínicas do mesmo agrupamento nunca repetem faixa. */
  function registrarNomeNaCadeira(o, numero, nome) {
    var texto = String(nome || '').trim();
    var atual = atribuicaoDaCadeira(o.chave, numero);
    if (atual) {
      if (!texto) {
        estado.atribuicoes = estado.atribuicoes.filter(function (a) { return a.id !== atual.id; });
        commit();
        return persistir(N.apagar('atribuicoes', atual.id), function () { estado.atribuicoes.push(atual); });
      }
      var antes = { nome: atual.nome, alunoId: atual.alunoId };
      atual.nome = texto;
      atual.alunoId = null;
      commit();
      return persistir(N.gravar('atribuicoes', atual.id, { nome: texto, alunoId: null }), function () {
        atual.nome = antes.nome; atual.alunoId = antes.alunoId;
      });
    }
    if (!texto) return global.Promise.resolve({ ok: true });
    var c = clinicaDaCadeira(numero, clinicasDoEscopo(o.agrupamentoId, o.escopo));
    var registro = {
      id: N.novoId('atribuicoes'), chave: o.chave, clinicaId: c ? c.id : null,
      cadeira: numero,
      /* `alunoId` sobrevive por causa dos registros antigos; `null` o
         Firestore aceita, `undefined` não. */
      alunoId: null, nome: texto, data: o.data,
      registradoPor: euId(), registradoEm: C.carimbo()
    };
    estado.atribuicoes.push(registro);
    commit();
    return persistir(N.gravar('atribuicoes', registro.id, registro), function () {
      estado.atribuicoes = estado.atribuicoes.filter(function (a) { return a.id !== registro.id; });
    });
  }

  /* ── Mutações: manutenção ─────────────────────────────────────────── */
  function proximoProtocolo() {
    var ano = String(C.parseISO(C.hojeISO()).getFullYear()).slice(2);
    var n = 1000 + estado.manutencoes.length + 1;
    return 'MNT-' + ano + '-' + n;
  }

  /* Levantamento automático do impacto: quais ocorrências dos próximos 14
     dias ficam sem cadeira com esta cadeira fora de operação. */
  function calcularImpacto(clinicaId, cadeira) {
    var hoje = C.hojeISO(), fim = C.addDays(hoje, 14);
    var jaInterditada = !!cadeiraEmManutencao(clinicaId, cadeira);
    var operantesDepois = cadeirasOperantes(clinicaId) - (jaInterditada ? 0 : 1);
    /* Com a alocação, afetada é a ocupação que TEM esta cadeira: é ela que
       precisa trocar de cadeira. A reserva integral, anterior a 05/10/2026,
       segura todas — medir por ela faria QUALQUER interdição marcar todas
       como afetadas, e aviso que grita sempre é aviso que ninguém lê. Nela
       vale a regra antiga: afetada é a que tem mais nomes registrados do que
       restará de operante. Uma ocupação de escopo duplo dispõe das cadeiras
       das duas clínicas, e o desconto é sobre as duas. */
    var afetadas = ocorrenciasIntervalo(hoje, fim, clinicaId).filter(function (o) {
      if (!o.integral) return o.cadeirasLista.indexOf(cadeira) !== -1;
      var disponiveis = cadeirasOperantesEscopo(o.agrupamentoId, o.escopo) - (jaInterditada ? 0 : 1);
      return atribuicoesDa(o.chave).length > disponiveis;
    });
    /* O campo continua `turmasAfetadas` porque está gravado assim em cada
       chamado já aberto; desde 05/10/2026 ele guarda o título da ocupação. */
    var turmasAfetadas = [];
    afetadas.forEach(function (o) {
      if (turmasAfetadas.indexOf(o.titulo) === -1) turmasAfetadas.push(o.titulo);
    });
    return {
      cadeirasOperantesDepois: operantesDepois,
      ocorrenciasAfetadas: afetadas.length,
      proximaAfetada: afetadas.length ? afetadas[0].data + ' ' + afetadas[0].inicio : null,
      turmasAfetadas: turmasAfetadas,
      janelaDias: 14,
      apuradoEm: C.carimbo()
    };
  }

  function abrirManutencao(dados) {
    var cat = null;
    D.CATEGORIAS_MANUTENCAO.forEach(function (c) { if (c.id === dados.categoria) cat = c; });
    if (!cat) return null;
    var motivo = String(dados.motivo || '').trim();
    if (estado.parametros.exigirMotivoManutencao && !motivo) return null;
    var m = {
      id: N.novoId('manutencoes'), protocolo: proximoProtocolo(),
      clinicaId: dados.clinicaId, cadeira: dados.cadeira,
      categoria: dados.categoria, criticidade: dados.criticidade || cat.criticidade,
      motivo: motivo,
      abertoPor: euId(), abertoEm: C.carimbo(),
      previsaoRetorno: dados.previsaoRetorno || C.addDays(C.hojeISO(), cat.prazoDias),
      status: 'aberta',
      fechadoPor: null, fechadoEm: null, laudo: null,
      impacto: calcularImpacto(dados.clinicaId, dados.cadeira)
    };
    estado.manutencoes.push(m);
    commit();
    persistir(N.gravar('manutencoes', m.id, m), function () {
      estado.manutencoes = estado.manutencoes.filter(function (x) { return x.id !== m.id; });
    });
    return m;
  }

  function encerrarManutencao(id, laudo) {
    var m = porId(estado.manutencoes, id);
    if (!m) return;
    var antes = { status: m.status, fechadoPor: m.fechadoPor, fechadoEm: m.fechadoEm, laudo: m.laudo };
    m.status = 'encerrada';
    m.fechadoPor = euId();
    m.fechadoEm = C.carimbo();
    m.laudo = laudo;
    commit();
    persistir(N.gravar('manutencoes', id, {
      status: m.status, fechadoPor: m.fechadoPor, fechadoEm: m.fechadoEm, laudo: m.laudo
    }), function () { Object.keys(antes).forEach(function (k) { m[k] = antes[k]; }); });
  }

  function historicoCadeira(numero) {
    return estado.manutencoes.filter(function (m) {
      return m.cadeira === numero;
    }).sort(function (a, b) { return String(b.abertoEm).localeCompare(String(a.abertoEm)); });
  }

  /* ── Mutações: disciplinas ────────────────────────────────────────────
     Turma e aluno saíram em 05/10/2026 (`salvarTurma`, `excluirTurma`,
     `vincularAluno`, `desvincularAluno`): disciplina é só disciplina, e o
     professor é ligado a ela pela tela Acessos. */
  function salvarDisciplina(id, dados) {
    var d = id ? disciplina(id) : null;
    var novo = !d;
    if (!d) { d = { id: N.novoId('disciplinas') }; estado.disciplinas.push(d); }
    var antes = JSON.parse(JSON.stringify(d));
    ['codigo', 'nome', 'nivel'].forEach(function (k) {
      if (dados[k] !== undefined) d[k] = dados[k];
    });
    commit();
    /* Payload explícito — não o objeto `d` inteiro, que carrega `id` e, nas
       disciplinas criadas antes de 14/09/2026, os campos extintos que a
       hidratação copia crus do Firestore. Sem `professores` também: quem
       grava o vínculo é `vincularDisciplinas`, e o merge preserva o campo.
       O que isto NÃO faz: N.gravar é set(dados, { merge: true }), então
       `especialidade` e `cargaHoraria` continuam gravados nos documentos
       antigos — deixar de enviá-los não os apaga. São lixo inerte, que nada
       lê. Purgar de verdade exigiria FieldValue.delete() ou faxina manual. */
    persistir(N.gravar('disciplinas', d.id, {
      codigo: d.codigo, nome: d.nome,
      /* `nivel` separa a disciplina da graduação da especialização da pós.
         Vai explícito mesmo na graduação para o campo existir em todo
         documento novo; a ausência continua valendo como graduação, que é o
         estado de tudo que foi gravado antes disto. */
      nivel: d.nivel === 'pos' ? 'pos' : 'graduacao'
    }), function () {
      if (novo) estado.disciplinas = estado.disciplinas.filter(function (x) { return x.id !== d.id; });
      else Object.keys(antes).forEach(function (k) { d[k] = antes[k]; });
    });
    return d;
  }

  /* ── Mutações: especialização da pós ──────────────────────────────────
     Só o nome: a turma interna que esta função criava até 05/10/2026 saiu,
     e o professor responsável é vinculado em Acessos, como o de qualquer
     disciplina. */
  function salvarEspecializacao(id, dados) {
    var nome = String(dados.nome || '').trim();
    if (!nome) return null;
    var atual = id ? disciplina(id) : null;
    if (id && !atual) return null;
    return salvarDisciplina(id, {
      codigo: (atual && atual.codigo) || proximoCodigoPos(),
      nome: nome, nivel: 'pos'
    });
  }

  /* Reservas que apontam para a disciplina, pelo `disciplinaId` ou pela
     turma antiga. As excluídas só entram a pedido: a limpeza precisa movê-
     las também, senão a recuperação devolveria uma reserva de disciplina
     apagada. */
  function reservasDaDisciplina(id, incluirExcluidas) {
    return estado.recorrencias.concat(estado.pontuais).filter(function (o) {
      if (!incluirExcluidas && estaExcluida(o)) return false;
      return disciplinaIdDe(o) === id;
    });
  }

  /* Sem cascata: disciplina com reserva não é removível — quem chama
     precisa checar antes por `reservasDaDisciplina` (a view bloqueia com um
     toast). Excluir sem essa checagem deixaria reservas apontando para uma
     disciplina que não existe, que a agenda mostra como "Disciplina
     removida". Vale para a pós também: a cascata que a especialização tinha
     tirava as reservas da agenda sem volta, e a exclusão de reserva hoje é
     reversível — quem quiser tirá-las faz isso pela agenda. */
  function excluirDisciplina(id) {
    var d = porId(estado.disciplinas, id);
    if (!d) return;
    estado.disciplinas = estado.disciplinas.filter(function (x) { return x.id !== id; });
    commit();
    persistir(N.apagar('disciplinas', id), function () {
      estado.disciplinas.push(d);
    });
  }

  /* ── Vínculo professor ↔ disciplina ───────────────────────────────────
     Feito pela tela Acessos, pessoa por pessoa: `ids` é a lista COMPLETA de
     disciplinas de `email`. Grava só as disciplinas que mudaram — e a que
     ainda herda o vínculo das turmas ganha a lista explícita, já com a
     mudança. */
  function vincularDisciplinas(email, ids) {
    var mudadas = [];
    estado.disciplinas.forEach(function (d) {
      var atual = professoresDaDisciplina(d);
      var tem = atual.indexOf(email) !== -1, quer = ids.indexOf(d.id) !== -1;
      if (tem === quer) return;
      mudadas.push({
        d: d, antes: d.professores,
        novo: quer ? atual.concat([email]) : atual.filter(function (x) { return x !== email; })
      });
    });
    if (!mudadas.length) return global.Promise.resolve({ ok: true });
    mudadas.forEach(function (m) { m.d.professores = m.novo; });
    commit();
    return persistir(global.Promise.all(mudadas.map(function (m) {
      return N.gravar('disciplinas', m.d.id, { professores: m.novo });
    })), function () {
      mudadas.forEach(function (m) {
        if (m.antes === undefined) delete m.d.professores; else m.d.professores = m.antes;
      });
    });
  }

  /* O mesmo vínculo pelo outro lado (16/11/2026): a tela Disciplinas
     escolhe os professores de UMA disciplina. `emails` é a lista COMPLETA.
     Mesma fonte de `vincularDisciplinas` — `disciplinas.professores` —, então
     o que uma tela grava a outra lê. A disciplina que ainda herdava o vínculo
     das turmas ganha a lista explícita (materializada) mesmo sem mudança:
     depois de salvar, o que se vê na tela é o que está gravado. */
  function vincularProfessores(disciplinaId, emails) {
    var d = disciplina(disciplinaId);
    if (!d) return global.Promise.resolve({ ok: false, mensagem: 'Disciplina não encontrada.' });
    var novo = [];
    (emails || []).forEach(function (e) {
      e = String(e || '').trim().toLowerCase();
      if (e && novo.indexOf(e) === -1) novo.push(e);
    });
    var atual = professoresDaDisciplina(d);
    var igual = Array.isArray(d.professores) && atual.length === novo.length &&
      novo.every(function (e) { return atual.indexOf(e) !== -1; });
    if (igual) return global.Promise.resolve({ ok: true });
    var antes = d.professores;
    d.professores = novo;
    commit();
    return persistir(N.gravar('disciplinas', d.id, { professores: novo }), function () {
      if (antes === undefined) delete d.professores; else d.professores = antes;
    });
  }

  /* ── Limpeza do cadastro ──────────────────────────────────────────────
     A turma saiu do modelo em 05/10/2026, mas o banco de produção ainda a
     carrega de três jeitos. A limpeza resolve os três de uma vez, com
     prévia e a pedido da coordenação — nunca sozinha, no boot:
       1. reserva antiga que aponta para TURMA ganha `disciplinaId`, o
          `responsavelId` que herdava dela e a turma escrita na descrição;
       2. disciplinas com a turma no NOME ("Implantodontia T1", "… T2") —
          que era como a pós distinguia turmas, sem ter turma — viram UMA
          disciplina com o nome-base, e as reservas de cada uma passam para
          ela com o "T1"/"T2" na descrição;
       3. disciplina cujo vínculo de professor ainda vem das turmas ganha a
          lista gravada em `professores`.
     É idempotente: o plano é recalculado do estado atual, então rodar de
     novo depois de uma falha parcial termina o que faltou. A coleção
     `turmas` não é apagada — fica inerte, e nada mais depende dela. */
  var RE_TURMA_FIM = /^(.*\S)[\s\-–—·:,(]+(?:turma|t)\s*\.?\s*-?\s*(\d{1,2}|[a-z])\)?\s*$/i;
  var RE_TURMA_INICIO = /^(?:turma|t)\s*\.?\s*-?\s*(\d{1,2}|[a-z])\s*[\-–—·:]+\s*(.+)$/i;

  /* "Implantodontia T1" → { base: "Implantodontia", turma: "T1" }. Também
     "Implantodontia - Turma 2", "Implantodontia (T3)" e "T1 - Implantodontia".
     Nome sem turma devolve null — "Prótese Total" não é a turma "o" da
     Prótese: o identificador precisa fechar o nome. */
  function separarTurmaDoNome(nome) {
    var s = String(nome || '').replace(/\s+/g, ' ').trim(), m;
    if ((m = RE_TURMA_FIM.exec(s))) {
      return { base: m[1].replace(/[\s\-–—·:,(]+$/, ''), turma: 'T' + m[2].toUpperCase() };
    }
    if ((m = RE_TURMA_INICIO.exec(s))) return { base: m[2].trim(), turma: 'T' + m[1].toUpperCase() };
    return null;
  }
  function chaveDeNome(s) { return String(s || '').replace(/\s+/g, ' ').trim().toLowerCase(); }

  function planoDeLimpeza() {
    var reservas = estado.recorrencias.concat(estado.pontuais);
    var migrar = reservas.filter(function (o) {
      var t = turmaLegada(o);
      return !o.disciplinaId && !!t && !!t.disciplinaId;
    });

    var grupos = {}, ordem = [];
    estado.disciplinas.forEach(function (d) {
      var s = separarTurmaDoNome(d.nome);
      if (!s || !s.base) return;
      var k = nivelDaDisciplina(d) + '|' + chaveDeNome(s.base);
      if (!grupos[k]) { grupos[k] = { nivel: nivelDaDisciplina(d), base: s.base, membros: [] }; ordem.push(k); }
      grupos[k].membros.push({ disciplina: d, turma: s.turma });
    });
    var unificar = ordem.map(function (k) {
      var g = grupos[k];
      /* O destino é a disciplina que JÁ tem o nome-base, quando existe; senão
         o primeiro membro, renomeado. */
      var existente = null;
      estado.disciplinas.forEach(function (d) {
        if (!existente && nivelDaDisciplina(d) === g.nivel && chaveDeNome(d.nome) === chaveDeNome(g.base)) existente = d;
      });
      var n = 0;
      g.membros.forEach(function (m) { n += reservasDaDisciplina(m.disciplina.id, true).length; });
      return {
        chave: k, nivel: g.nivel, base: g.base, membros: g.membros, reservas: n,
        destino: existente || g.membros[0].disciplina, renomear: !existente
      };
    });

    var professores = estado.disciplinas.filter(function (d) {
      return !Array.isArray(d.professores) && professoresDaDisciplina(d).length > 0;
    });
    return {
      migrar: migrar, unificar: unificar, professores: professores,
      vazio: !migrar.length && !unificar.length && !professores.length
    };
  }

  /* Executa o plano. `chaves` restringe os grupos de unificação aos que a
     coordenação deixou marcados na prévia; migração e vínculo de professor
     vão sempre — não há o que decidir neles. */
  function executarLimpeza(plano, chaves) {
    var reservasMudadas = {}, discMudadas = {}, apagar = [];
    function mudar(alvo, mapa, campos) {
      var reg = mapa[alvo.id] || (mapa[alvo.id] = {});
      Object.keys(campos).forEach(function (k) { alvo[k] = campos[k]; reg[k] = campos[k]; });
    }

    /* 3 antes de tudo: é o único que ainda lê turma para decidir. */
    plano.professores.forEach(function (d) {
      mudar(d, discMudadas, { professores: professoresDaDisciplina(d) });
    });

    /* 1. Os campos são calculados ANTES de aplicados: com `disciplinaId`
       gravado, `descricaoDe` deixa de trazer a turma antiga. */
    plano.migrar.forEach(function (o) {
      var t = turmaLegada(o);
      if (!t) return;
      var campos = { disciplinaId: t.disciplinaId, descricao: descricaoDe(o) };
      if (!o.responsavelId && t.professorCoordenadorId) campos.responsavelId = t.professorCoordenadorId;
      mudar(o, reservasMudadas, campos);
    });

    /* 2. */
    var reservas = estado.recorrencias.concat(estado.pontuais);
    plano.unificar.forEach(function (g) {
      if (chaves && chaves.indexOf(g.chave) === -1) return;
      var profs = professoresDaDisciplina(g.destino);
      g.membros.forEach(function (m) {
        var d = m.disciplina;
        reservas.forEach(function (o) {
          if (disciplinaIdDe(o) !== d.id) return;
          var desc = descricaoDe(o);
          if (desc.indexOf(m.turma) === -1) desc = m.turma + (desc ? ' · ' + desc : '');
          mudar(o, reservasMudadas, { disciplinaId: g.destino.id, descricao: desc });
        });
        professoresDaDisciplina(d).forEach(function (p) { if (profs.indexOf(p) === -1) profs.push(p); });
        if (d.id !== g.destino.id) apagar.push(d);
      });
      var campos = { professores: profs };
      if (g.renomear) campos.nome = g.base;
      mudar(g.destino, discMudadas, campos);
    });

    var idsApagados = apagar.map(function (d) { return d.id; });
    estado.disciplinas = estado.disciplinas.filter(function (d) { return idsApagados.indexOf(d.id) === -1; });
    commit();

    var passos = [];
    Object.keys(reservasMudadas).forEach(function (id) {
      passos.push(N.gravar('ocupacoes', id, reservasMudadas[id]));
    });
    Object.keys(discMudadas).forEach(function (id) {
      if (idsApagados.indexOf(id) === -1) passos.push(N.gravar('disciplinas', id, discMudadas[id]));
    });
    idsApagados.forEach(function (id) { passos.push(N.apagar('disciplinas', id)); });
    var contagem = {
      reservas: Object.keys(reservasMudadas).length,
      disciplinas: Object.keys(discMudadas).length, apagadas: idsApagados.length
    };
    /* Sem desfazer peça por peça: a falha pode ter sido parcial. Relê o
       acervo do servidor, que é a verdade — e a limpeza pode rodar de novo. */
    return persistir(global.Promise.all(passos), function () {
      carregar().then(function () { commit(); });
    }).then(function (r) { r.contagem = contagem; return r; });
  }

  /* ── Backup e virada de semestre (10/12/2026; ajustada em 14/12/2026) ──
     A virada tira do banco as reservas que TERMINAM antes do início do
     novo semestre (recorrentes, pontuais, pedidos, excluídas, encontros
     alterados), tira essas mesmas entradas do `indices/{agrupamentoId}` e
     apaga as disciplinas que nenhuma reserva restante usa (com o vínculo
     dos professores, que mora nelas). O que cai a partir do início do novo
     semestre FICA — é o que a coordenação já planejou com antecedência —, e
     com ele o índice e as disciplinas de que depende. Fica também o resto:
     acessos, estrutura, parâmetros, manutenções, nomes nas cadeiras e o
     legado `turmas`/`alunos`/`matriculas`. Nada é copiado.

     É operação em massa: não passa por `avisando` e não gera e-mail.
     Também não passa por `persistir`, que desfaria o cache peça por peça —
     aqui a falha pode ser parcial, e quem sabe o que sobrou é o servidor.
     Por isso é idempotente: cada passo relê o banco e só age no que ainda
     está lá; rodar de novo termina o que faltou. */
  var SAI_NA_VIRADA = ['ocupacoes', 'indices', 'disciplinas'];

  /* Envelope do arquivo de backup. `colecoes` vem cru de N.lerBackup. */
  function montarBackup(colecoes) {
    var contagens = {};
    Object.keys(colecoes).forEach(function (k) { contagens[k] = colecoes[k].length; });
    return {
      formato: 'ocupa-backup', versaoFormato: 1,
      projeto: 'ocupa-odonto',
      geradoEm: new Date().toISOString(), geradoPor: euId(),
      /* Hora de Brasília, para o nome do arquivo (geradoEm é UTC). */
      geradoEmLocal: C.hojeISO() + ' ' + C.agoraHHMM(),
      periodoLetivo: estado.periodoLetivo, semestre: estado.semestre,
      tiposEspeciais: 'Valores com "__tipo" (timestamp, geopoint, referencia, bytes) eram tipos do Firestore; timestamp guarda segundos e nanos.',
      contagens: contagens,
      colecoes: colecoes
    };
  }

  function nomeDoBackup(backup) {
    var dia = String(backup.geradoEmLocal).slice(0, 10);
    var hora = String(backup.geradoEmLocal).slice(11, 16).replace(':', 'h');
    return 'ocupa-backup-' + dia + '-' + hora + '-semestre-' + (backup.periodoLetivo || 'sem-periodo') + '.json';
  }

  /* Sugestão do período do semestre novo a partir da data de início — a
     mesma regra da semente (janeiro a junho = .1). */
  function periodoDaData(iso) {
    if (!C.dataValida(iso)) return '';
    var d = C.parseISO(iso);
    return d.getFullYear() + '.' + (d.getMonth() < 6 ? '1' : '2');
  }

  /* ── Reserva fora do semestre (14/12/2026) ────────────────────────────
     A coordenação planeja o semestre seguinte antes de virar: reservar
     fora do semestre gravado é permitido, com um aviso neutro no
     formulário. O que segue barrado é data passada (cadastro retroativo) e
     data além de dois anos — guarda contra ano digitado errado, que geraria
     milhares de encontros. */
  function limiteFuturo() { return C.addDays(C.hojeISO(), 730); }
  function dentroDoSemestre(iso) {
    var s = estado.semestre || {};
    if (!C.dataValida(s.inicio) || !C.dataValida(s.fim)) return true;
    return iso >= s.inicio && iso <= s.fim;
  }
  /* Quantas das datas caem fora do semestre gravado. */
  function foraDoSemestre(datas) {
    return (datas || []).filter(function (d) { return !dentroDoSemestre(d); }).length;
  }
  function rotuloSemestre() {
    var s = estado.semestre || {};
    if (!C.dataValida(s.inicio) || !C.dataValida(s.fim)) return estado.periodoLetivo || '';
    return estado.periodoLetivo + ' (' + C.fmtDia(s.inicio) + '–' + C.fmtDiaAno(s.fim) + ')';
  }
  /* Faixa de datas da visão "Por disciplina" e da folha dela: o semestre
     gravado, esticado até a última reserva da disciplina. Quando todas as
     reservas dela começam depois do semestre (só planejamento do
     seguinte), a faixa começa na primeira delas, e não meses antes. */
  function periodoDaDisciplina(id) {
    var s = estado.semestre || {};
    var ini = C.dataValida(s.inicio) ? s.inicio : C.hojeISO();
    var fim = C.dataValida(s.fim) && s.fim >= ini ? s.fim : C.addDays(ini, 18 * 7);
    var primeira = null, ultima = null;
    reservasDaDisciplina(id).forEach(function (r) {
      var a = r.tipo === 'pontual' ? r.data : r.vigenciaInicio;
      var b = r.tipo === 'pontual' ? r.data : r.vigenciaFim;
      if (C.dataValida(a) && (!primeira || a < primeira)) primeira = a;
      if (C.dataValida(b) && (!ultima || b > ultima)) ultima = b;
    });
    if (primeira && primeira > fim) ini = primeira;
    if (ultima && ultima > fim) fim = ultima;
    return { inicio: ini, fim: fim };
  }

  /* O período letivo da reserva: o do semestre gravado quando ela começa
     dentro dele; senão, o da própria data (jan–jun = .1). */
  function periodoDe(iso) {
    if (!C.dataValida(iso) || dentroDoSemestre(iso)) return estado.periodoLetivo;
    return periodoDaData(iso);
  }

  /* Último dia em que a reserva acontece (documento cru). Recorrente:
     o fim da vigência ou a véspera do encerramento; pontual: a data. */
  function ultimoDiaDe(o) {
    if (o.tipo === 'pontual') return o.data || '';
    var f = o.vigenciaFim || '';
    if (o.encerradaEm) f = menorISO(f, C.addDays(String(o.encerradaEm).slice(0, 10), -1));
    return f;
  }

  /* Prévia: o que sai e o que fica, contado sobre o MESMO retrato que foi
     para o arquivo de backup. `inicioNovo` é o início do novo semestre: sai
     a reserva cujo último dia é anterior a ele. O encontro alterado e a
     recorrência de onde ele saiu andam JUNTOS — se um fica, o outro fica,
     senão o "Desfazer alteração" apontaria para o nada. */
  function planoDeVirada(backup, inicioNovo) {
    var col = backup.colecoes;
    function n(k) { return (col[k] || []).length; }
    var docs = (col.ocupacoes || []).map(function (x) {
      var o = {}; Object.keys(x.dados || {}).forEach(function (k) { o[k] = x.dados[k]; }); o.id = x.id; return o;
    });
    var porId = {};
    docs.forEach(function (o) { porId[o.id] = o; });
    var fica = {};
    docs.forEach(function (o) { if (C.dataValida(inicioNovo) && ultimoDiaDe(o) >= inicioNovo) fica[o.id] = true; });
    /* Os pares encontro alterado ↔ recorrência, até estabilizar. */
    var mudou = true;
    while (mudou) {
      mudou = false;
      docs.forEach(function (o) {
        var par = o.origemRecorrenciaId;
        if (!par || !porId[par]) return;
        if (fica[o.id] !== fica[par]) { fica[o.id] = fica[par] = true; mudou = true; }
      });
    }
    var sai = docs.filter(function (o) { return !fica[o.id]; });
    var ficam = docs.filter(function (o) { return fica[o.id]; });

    var discUsadas = {};
    ficam.forEach(function (o) { var d = disciplinaIdDe(o); if (d) discUsadas[d] = true; });
    var disc = (col.disciplinas || []).map(function (x) { var d = x.dados || {}; return { id: x.id, nivel: d.nivel, professores: d.professores }; });
    var discSai = disc.filter(function (d) { return !discUsadas[d.id]; });

    var idsSai = {};
    sai.forEach(function (o) { idsSai[o.id] = true; });
    var itensSai = 0, itensFicam = 0;
    (col.indices || []).forEach(function (x) {
      ((x.dados && x.dados.itens) || []).forEach(function (i) { if (idsSai[i.id]) itensSai++; else itensFicam++; });
    });
    var manut = (col.manutencoes || []).map(function (x) { return x.dados || {}; });

    var hoje = C.hojeISO(), fim = estado.semestre.fim;
    var porVir = 0;
    if (C.dataValida(fim) && fim >= hoje) {
      porVir = ocorrenciasIntervalo(hoje, menorISO(fim, C.dataValida(inicioNovo) ? C.addDays(inicioNovo, -1) : fim)).length;
    }

    function tipos(l) {
      return {
        total: l.length,
        recorrentes: l.filter(function (o) { return o.tipo !== 'pontual'; }).length,
        pontuais: l.filter(function (o) { return o.tipo === 'pontual' && (!o.situacao || o.situacao === 'aprovada'); }).length,
        pedidos: l.filter(function (o) { return o.tipo === 'pontual' && o.situacao && o.situacao !== 'aprovada'; }).length,
        excluidas: l.filter(function (o) { return !!o.excluidaEm; }).length
      };
    }
    return {
      inicioNovo: inicioNovo,
      ids: {
        ocupacoes: sai.map(function (o) { return o.id; }),
        disciplinas: discSai.map(function (d) { return d.id; }),
        indices: (col.indices || []).map(function (x) { return x.id; }),
        /* Tudo o que o backup tem, para a conferência de "gravado depois". */
        noBackup: docs.map(function (o) { return o.id; }).concat(disc.map(function (d) { return d.id; }))
      },
      sai: {
        reservas: tipos(sai),
        itensIndice: itensSai,
        disciplinas: discSai.length,
        graduacao: discSai.filter(function (d) { return d.nivel !== 'pos'; }).length,
        pos: discSai.filter(function (d) { return d.nivel === 'pos'; }).length,
        comProfessores: discSai.filter(function (d) { return (d.professores || []).length > 0; }).length
      },
      fica: {
        reservas: tipos(ficam),
        itensIndice: itensFicam,
        disciplinas: disc.length - discSai.length,
        autorizados: n('autorizados'), agrupamentos: n('agrupamentos'), clinicas: n('clinicas'),
        config: n('config'),
        manutencoes: manut.length,
        manutencoesAbertas: manut.filter(function (m) { return m.status === 'aberta'; }).length,
        atribuicoes: n('atribuicoes'),
        turmas: n('turmas'), alunos: n('alunos'), matriculas: n('matriculas')
      },
      semestreAtual: { periodoLetivo: estado.periodoLetivo, inicio: estado.semestre.inicio, fim: fim },
      semestreAcabou: !C.dataValida(fim) || fim < hoje,
      encontrosPorVir: porVir
    };
  }

  /* Executa a virada. `novo` = { periodoLetivo, inicio, fim }; `plano` é o
     de planoDeVirada com o MESMO início. `aoAvancar(texto)` narra o passo.
     Antes de apagar, confere que o banco não ganhou reserva nem disciplina
     DEPOIS do backup: o que não está no arquivo não pode sair, e reserva
     nova pode usar disciplina que o plano mandaria apagar. */
  function executarVirada(plano, novo, aoAvancar) {
    function narrar(t) { if (aoAvancar) aoAvancar(t); }
    var etapa = 'conferência';
    var feito = { ocupacoes: 0, indices: 0, disciplinas: 0 };
    var noBackup = {};
    plano.ids.noBackup.forEach(function (id) { noBackup[id] = true; });
    var atuais = {};
    function presentes(ids, k) { return ids.filter(function (id) { return atuais[k].indexOf(id) !== -1; }); }

    if (plano.inicioNovo !== novo.inicio) {
      return global.Promise.resolve({ ok: false, etapa: etapa, feito: feito,
        mensagem: 'A prévia foi feita para outro início de semestre. Confira as datas de novo.' });
    }
    narrar('Conferindo o banco contra o backup…');
    return global.Promise.all(SAI_NA_VIRADA.map(function (k) {
      return N.lerColecao(k).then(function (l) { atuais[k] = l.map(function (d) { return d.id; }); });
    })).then(function () {
      var novos = atuais.ocupacoes.concat(atuais.disciplinas).filter(function (id) { return !noBackup[id]; });
      if (novos.length) {
        throw { mensagem: 'O banco tem ' + C.plural(novos.length, 'registro') + ' que não está no backup ' +
          '(gravado depois dele). Nada foi apagado. Feche, abra de novo e baixe um backup novo.' };
      }
      etapa = 'reservas';
      var ids = presentes(plano.ids.ocupacoes, 'ocupacoes');
      narrar('Apagando ' + C.plural(ids.length, 'reserva') + ' encerrada antes de ' + C.fmtDiaAno(novo.inicio) + '…');
      return N.apagarEmLotes('ocupacoes', ids, function (c, i, t) { feito.ocupacoes = i; narrar('Reservas: ' + i + ' de ' + t); });
    }).then(function (q) {
      feito.ocupacoes = q;
      etapa = 'índices';
      /* Cada índice perde só as entradas das reservas que saíram, numa
         transação (pode haver gente reservando 2027 ao mesmo tempo). */
      var ags = atuais.indices.slice();
      narrar('Tirando as reservas apagadas de ' + C.plural(ags.length, 'índice') + ' de cadeiras…');
      return ags.reduce(function (p, ag) {
        return p.then(function () {
          return N.tirarDoIndice(ag, plano.ids.ocupacoes).then(function () { feito.indices++; });
        });
      }, global.Promise.resolve());
    }).then(function () {
      etapa = 'disciplinas';
      var ids = presentes(plano.ids.disciplinas, 'disciplinas');
      narrar('Apagando ' + C.plural(ids.length, 'disciplina') + ' sem reserva…');
      return N.apagarEmLotes('disciplinas', ids, function (c, i, t) { feito.disciplinas = i; narrar('Disciplinas: ' + i + ' de ' + t); });
    }).then(function (q) {
      feito.disciplinas = q;
      etapa = 'semestre';
      narrar('Gravando o semestre ' + novo.periodoLetivo + '…');
      /* Por último: enquanto o semestre não muda, a virada não terminou, e
         a tela continua oferecendo rodar de novo. */
      return N.gravar('config', 'sistema', {
        periodoLetivo: novo.periodoLetivo,
        semestre: { inicio: novo.inicio, fim: novo.fim }
      });
    }).then(function () {
      narrar('Relendo o banco…');
      return carregar().then(function () { commit(); return { ok: true, feito: feito }; });
    }, function (e) {
      var msg = (e && e.mensagem) || (e && e.message) || 'falha de rede ou de permissão';
      if (global.console) global.console.error('virada parou em ' + etapa + ':', e);
      /* O cache pode ter ficado para trás em relação ao banco: relê. */
      return carregar().then(function () { commit(); }, function () { })
        .then(function () { return { ok: false, etapa: etapa, feito: feito, mensagem: msg, codigo: e && e.code }; });
    });
  }

  /* ── Mutações: acessos ────────────────────────────────────────────────
     Com a lista no Firestore, conceder acesso pela tela voltou a ser
     verdade: vale para todo mundo, não só para o navegador de quem clicou.
     São as Security Rules que garantem que só o coordenador escreve aqui —
     a interface esconde o botão, o servidor é quem recusa. */
  function salvarAutorizado(email, dados) {
    var chave = String(email || '').trim().toLowerCase();
    if (!chave) return global.Promise.resolve({ ok: false, mensagem: 'Informe o e-mail.' });
    return persistir(N.gravar('autorizados', chave, {
      nome: dados.nome || chave.split('@')[0],
      nivel: dados.nivel || dados.perfil,
      ativo: dados.ativo !== false
    }));
  }

  function removerAutorizado(email) {
    var chave = String(email || '').trim().toLowerCase();
    if (chave === euId()) {
      return global.Promise.resolve({ ok: false, mensagem: 'Você não pode remover o próprio acesso.' });
    }
    return persistir(N.apagar('autorizados', chave));
  }

  /* ── Mutações: clínicas e parâmetros ─────────────────────────────── */
  function atualizarClinica(id, dados) {
    var c = clinica(id); if (!c) return;
    var antes = JSON.parse(JSON.stringify(c));
    /* 'cadeiras' fica de fora de propósito. Não é mais porque 14 seja
       invariante — as pré-clínicas têm 70 e 20 —, e sim porque a numeração
       das cadeiras é GLOBAL e contínua: mudar o tamanho de uma clínica
       deslocaria a primeira cadeira de todas as seguintes, e com ela cada
       manutenção e cada atribuição já gravada, que guardam o número global.
       Trocar o tamanho exige remapear esses registros — não é um campo de
       formulário. */
    ['nome', 'abertura', 'fechamento'].forEach(function (k) {
      if (dados[k] !== undefined) c[k] = dados[k];
    });
    commit();
    persistir(N.gravar('clinicas', id, {
      nome: c.nome, abertura: c.abertura, fechamento: c.fechamento
    }), function () { Object.keys(antes).forEach(function (k) { c[k] = antes[k]; }); });
  }

  function atualizarParametros(dados) {
    var antes = JSON.parse(JSON.stringify(estado.parametros));
    Object.keys(dados).forEach(function (k) { estado.parametros[k] = dados[k]; });
    commit();
    persistir(N.gravar('config', 'sistema', { parametros: estado.parametros }), function () {
      estado.parametros = antes;
    });
  }

  function atualizarSemestre(inicio, fim) {
    var antes = { inicio: estado.semestre.inicio, fim: estado.semestre.fim };
    estado.semestre = { inicio: inicio, fim: fim };
    commit();
    persistir(N.gravar('config', 'sistema', { semestre: estado.semestre }), function () {
      estado.semestre = antes;
    });
  }

  /* ── Provisionamento ──────────────────────────────────────────────────
     O Firestore nasce vazio, e sem agrupamentos e clínicas nenhuma tela tem
     o que mostrar. Isto grava a estrutura física uma única vez, a partir de
     Dados.semente(). Não toca em pessoas nem em atividade: só a estrutura e
     a configuração inicial do semestre. */
  function estruturaPendente() {
    return !!estado && !estado.agrupamentos.length;
  }

  function provisionarEstrutura() {
    var base = D.semente();
    var passos = [];
    base.agrupamentos.forEach(function (g) {
      passos.push(N.gravar('agrupamentos', g.id, { nome: g.nome, clinicas: g.clinicas }));
    });
    base.clinicas.forEach(function (c) {
      passos.push(N.gravar('clinicas', c.id, {
        nome: c.nome, agrupamentoId: c.agrupamentoId, especialidade: c.especialidade,
        cadeiras: c.cadeiras, primeiraCadeira: c.primeiraCadeira,
        semCadeiras: !!c.semCadeiras,
        abertura: c.abertura, fechamento: c.fechamento
      }));
    });
    passos.push(N.gravar('config', 'sistema', {
      versao: VERSAO, periodoLetivo: base.periodoLetivo,
      semestre: base.semestre, parametros: base.parametros
    }));
    return persistir(global.Promise.all(passos).then(function () { return carregar(); })
      .then(function () { commit(); return true; }));
  }

  /* Banco JÁ provisionado que não tem algum agrupamento ou clínica da
     semente — foi o caso dos três ambientes sem cadeira, em 29/10/2026. A
     semente só alcança banco vazio, e antes disso cada estrutura nova
     entrava gravada à mão no console (as pré-clínicas, em 22/09/2026).
     Agora ela entra no primeiro login da coordenação (app.js), pelo mesmo
     caminho das Security Rules. CRIA o que falta, pelo id; do que já está
     no banco só toca o NOME, e só quando ele ainda é o nome antigo da
     semente (`Dados.NOMES_ANTIGOS` — os três ambientes encurtados em
     30/10/2026). Horário, tamanho e nome editado à mão ficam como estão. */
  function estruturaFaltando() {
    if (!estado || !estado.agrupamentos.length) return { agrupamentos: [], clinicas: [], renomear: [] };
    var base = D.semente();
    var antigos = D.NOMES_ANTIGOS || {};
    var renomear = [];
    function conferir(colecao, atual, novo) {
      if (atual && antigos[novo.id] && atual.nome === antigos[novo.id] && novo.nome !== atual.nome) {
        renomear.push({ colecao: colecao, id: novo.id, nome: novo.nome });
      }
    }
    base.agrupamentos.forEach(function (g) { conferir('agrupamentos', agrupamento(g.id), g); });
    base.clinicas.forEach(function (c) { conferir('clinicas', clinica(c.id), c); });
    return {
      agrupamentos: base.agrupamentos.filter(function (g) { return !agrupamento(g.id); }),
      clinicas: base.clinicas.filter(function (c) { return !clinica(c.id); }),
      renomear: renomear
    };
  }
  function completarEstrutura() {
    var f = estruturaFaltando();
    if (!f.agrupamentos.length && !f.clinicas.length && !f.renomear.length) {
      return global.Promise.resolve({ ok: true, valor: [] });
    }
    var passos = f.renomear.map(function (x) { return N.gravar(x.colecao, x.id, { nome: x.nome }); });
    f.clinicas.forEach(function (c) {
      passos.push(N.gravar('clinicas', c.id, {
        nome: c.nome, agrupamentoId: c.agrupamentoId, especialidade: c.especialidade,
        cadeiras: c.cadeiras, primeiraCadeira: c.primeiraCadeira,
        semCadeiras: !!c.semCadeiras,
        abertura: c.abertura, fechamento: c.fechamento
      }));
    });
    f.agrupamentos.forEach(function (g) {
      passos.push(N.gravar('agrupamentos', g.id, { nome: g.nome, clinicas: g.clinicas }));
    });
    return persistir(global.Promise.all(passos).then(function () { return carregar(); })
      .then(function () {
        commit();
        return f.agrupamentos.map(function (g) { return g.nome; });
      }));
  }

  /* ── Métricas ─────────────────────────────────────────────────────────
     A semana letiva é segunda a sábado. Antes o painel somava 7 dias e os
     relatórios 6, e as duas telas discordavam sobre a mesma semana. */
  function fimDaSemana(ini) { return C.addDays(ini, 5); }

  /* Horas de USO de uma clínica num dia: a UNIÃO dos intervalos das
     ocupações dela. Desde 05/10/2026 duas reservas podem dividir a clínica no
     mesmo horário, cada uma com as suas cadeiras — somar as durações
     contaria a mesma hora duas vezes e a clínica passaria de 100%. */
  function horasDeUso(lista) {
    var faixas = lista.map(function (o) { return [C.toMin(o.inicio), C.toMin(o.fim)]; })
      .sort(function (a, b) { return a[0] - b[0]; });
    var total = 0, ini = null, fim = null;
    faixas.forEach(function (f) {
      if (ini === null || f[0] > fim) {
        if (ini !== null) total += fim - ini;
        ini = f[0]; fim = f[1];
      } else if (f[1] > fim) {
        fim = f[1];
      }
    });
    if (ini !== null) total += fim - ini;
    return total / 60;
  }
  function horasDaClinica(clinicaId, ini, fim) {
    var h = 0, d = ini, guarda = 0;
    while (d <= fim && guarda++ < 400) {
      h += horasDeUso(ocorrenciasDoDia(d, clinicaId));
      d = C.addDays(d, 1);
    }
    return h;
  }
  /* Cadeiras de uma ocorrência que caem DENTRO de uma clínica: a ocupação
     das duas clínicas tem parte das cadeiras em cada uma. */
  function cadeirasNaClinica(o, clinicaId) {
    var f = faixaCadeiras(clinicaId);
    return o.cadeirasLista.filter(function (n) { return n >= f[0] && n <= f[1]; }).length;
  }

  /* Horas de clínica, e não horas de relógio: uma ocupação das duas
     clínicas consome hora nas duas. */
  function horasPorClinica(ini) {
    var fim = fimDaSemana(ini);
    return estado.clinicas.map(function (c) {
      return { clinica: c, horas: horasDaClinica(c.id, ini, fim) };
    });
  }
  function horasSemana(ini) {
    return horasPorClinica(ini).reduce(function (s, x) { return s + x.horas; }, 0);
  }
  function horasPorAgrupamento(ini) {
    var fim = fimDaSemana(ini);
    return estado.agrupamentos.map(function (g) {
      var h = 0;
      clinicasDoAgrupamento(g.id).forEach(function (c) { h += horasDaClinica(c.id, ini, fim); });
      return { agrupamento: g, horas: h };
    });
  }
  /* Cadeira·hora: a medida de ocupação que a reserva por quantidade pede.
     Uma clínica de 14 cadeiras com uma turma de 7 a manhã inteira está em
     uso a manhã inteira, mas só meio ocupada — e é a outra metade que fica
     livre para reserva. */
  function cadeirasHoraPorClinica(ini) {
    var fim = fimDaSemana(ini);
    return estado.clinicas.map(function (c) {
      var ch = 0;
      ocorrenciasIntervalo(ini, fim, c.id).forEach(function (o) {
        ch += C.duracaoH(o.inicio, o.fim) * cadeirasNaClinica(o, c.id);
      });
      return { clinica: c, cadeirasHora: ch };
    });
  }
  function horasPorDisciplina(ini) {
    var fim = fimDaSemana(ini), mapa = {};
    ocorrenciasIntervalo(ini, fim).forEach(function (o) {
      if (!o.disciplinaId) return;
      mapa[o.disciplinaId] = (mapa[o.disciplinaId] || 0) + C.duracaoH(o.inicio, o.fim);
    });
    return estado.disciplinas.map(function (d) {
      return { disciplina: d, horas: mapa[d.id] || 0 };
    }).sort(function (a, b) { return b.horas - a.horas; });
  }
  function emAndamento() {
    return ocorrenciasDoDia(C.hojeISO()).filter(function (o) {
      return statusOcorrencia(o) === 'em_andamento';
    });
  }
  /* Cadeira EM USO é cadeira alocada a uma ocupação em andamento — desde
     05/10/2026 a alocação já é a marcação de uso, sem o professor registrar
     cadeira por cadeira. A reserva integral antiga conta o escopo inteiro,
     que é o que ela segura. */
  function cadeirasEmUsoAgora() {
    var n = 0;
    emAndamento().forEach(function (o) { n += o.cadeiras; });
    return n;
  }

  /* ── Permissão sobre as cadeiras de uma reserva ───────────────────────
     Coordenação troca as cadeiras de qualquer reserva; o professor, as da
     reserva pela qual responde e as das disciplinas a que está vinculado —
     "o professor responsável por cada disciplina que está ocupando".
     Aceita documento ou ocorrência: as duas formas passam pelos mesmos
     resolvedores. */
  function podeGerirCadeiras(o) {
    if (!o || !usuarioAtual || !pode('cadeira.ocupar')) return false;
    /* Ambiente sem cadeira: não há cadeira para trocar. Pré-clínica é
       reservada inteira: não há cadeira de fora para trocar por uma dela. */
    if (escopoSemCadeiras(o.agrupamentoId, o.escopo)) return false;
    if (escopoInteiro(o.agrupamentoId, o.escopo)) return false;
    if (usuarioAtual.perfil === 'coordenador') return true;
    var doc = o.origemId ? reservaPorId(o.origemId) : o;
    if (!doc) return false;
    if (responsavelDe(doc) === usuarioAtual.id) return true;
    var did = disciplinaIdDe(doc);
    return !!did && professoresDaDisciplina(disciplina(did)).indexOf(usuarioAtual.id) !== -1;
  }
  /* Com a aprovação ligada, o professor TROCA cadeiras e pode devolver
     algumas, mas não cresce a reserva além do que a coordenação aprovou —
     senão pedir 5 e depois marcar 14 passaria por fora da fila. */
  function limiteDeCadeiras(o) {
    var doc = o && o.origemId ? reservaPorId(o.origemId) : o;
    if (!doc) return 0;
    var cap = capacidadeEscopo(doc.agrupamentoId, doc.escopo);
    if (!usuarioAtual || usuarioAtual.perfil === 'coordenador' || !exigirAprovacao()) return cap;
    return Math.min(cap, quantidadeDe(doc));
  }
  function totalCadeiras() {
    return estado.clinicas.reduce(function (s, c) { return s + c.cadeiras; }, 0);
  }

  /* Consulta os tipos vigentes E os legados: sem os legados, uma atividade
     gravada antes de 17/09/2026 apareceria com o id cru ("reposicao").
     'aula' é o tipo das recorrentes gravadas antes de 05/10/2026, que não
     tinham campo de tipo; quem precisa distinguir graduação de pós nelas usa
     `nivelDe`, que olha a disciplina. */
  function rotuloTipoAtividade(id) {
    var r = id;
    D.TIPOS_ATIVIDADE.concat(D.TIPOS_LEGADOS).forEach(function (t) {
      if (t.id === id) r = t.rotulo;
    });
    return id === 'aula' ? 'Graduação' : r;
  }
  function rotuloCategoriaManutencao(id) {
    var r = id;
    D.CATEGORIAS_MANUTENCAO.forEach(function (c) { if (c.id === id) r = c.rotulo; });
    return r;
  }

  global.Store = {
    get estado() { return estado; },
    carregar: carregar, assinar: assinar, emitir: emitir,
    entrar: entrar, conferir: conferir,
    salvarAutorizado: salvarAutorizado, removerAutorizado: removerAutorizado,
    usuario: usuario, sair: sair, pode: pode,
    clinica: clinica, nomeClinica: nomeClinica,
    agrupamento: agrupamento, nomeAgrupamento: nomeAgrupamento,
    clinicasDoAgrupamento: clinicasDoAgrupamento, agrupamentoDaClinica: agrupamentoDaClinica,
    clinicasDoEscopo: clinicasDoEscopo, idsDoEscopo: idsDoEscopo,
    escopoCobre: escopoCobre, escoposColidem: escoposColidem,
    faixaCadeiras: faixaCadeiras, faixaEscopo: faixaEscopo, clinicaDaCadeira: clinicaDaCadeira,
    rotuloEscopo: rotuloEscopo, localCadeira: localCadeira,
    capacidadeEscopo: capacidadeEscopo, cadeirasOperantesEscopo: cadeirasOperantesEscopo,
    cadeirasInterditadas: cadeirasInterditadas,
    poolDoEscopo: poolDoEscopo, rotuloEscopoCurto: rotuloEscopoCurto,
    ehPreClinica: ehPreClinica, ambienteDe: ambienteDe,
    semCadeiras: semCadeiras, escopoSemCadeiras: escopoSemCadeiras, escopoInteiro: escopoInteiro,
    podeEscolherCor: podeEscolherCor,
    disciplina: disciplina,
    aluno: aluno, pessoa: pessoa, nomePessoa: nomePessoa,
    subtituloAgrupamento: subtituloAgrupamento,
    ehEspecializacao: ehEspecializacao, especializacoes: especializacoes,
    disciplinasDeGraduacao: disciplinasDeGraduacao, disciplinasDoNivel: disciplinasDoNivel,
    nivelDaDisciplina: nivelDaDisciplina,
    rotuloDisciplina: rotuloDisciplina, rotuloDisciplinaLongo: rotuloDisciplinaLongo,
    subtituloDisciplina: subtituloDisciplina,
    professoresDaDisciplina: professoresDaDisciplina, disciplinasDoProfessor: disciplinasDoProfessor,
    disciplinaIdDe: disciplinaIdDe, disciplinaDe: disciplinaDe, responsavelDe: responsavelDe,
    descricaoDe: descricaoDe, nivelDe: nivelDe,
    salvarEspecializacao: salvarEspecializacao, reservasDaDisciplina: reservasDaDisciplina,
    vincularDisciplinas: vincularDisciplinas, vincularProfessores: vincularProfessores,
    separarTurmaDoNome: separarTurmaDoNome,
    planoDeLimpeza: planoDeLimpeza, executarLimpeza: executarLimpeza,
    montarBackup: montarBackup, nomeDoBackup: nomeDoBackup, periodoDaData: periodoDaData,
    planoDeVirada: planoDeVirada, executarVirada: executarVirada,
    limiteFuturo: limiteFuturo, dentroDoSemestre: dentroDoSemestre, foraDoSemestre: foraDoSemestre,
    rotuloSemestre: rotuloSemestre, periodoDe: periodoDe, periodoDaDisciplina: periodoDaDisciplina,
    manutencoesAbertas: manutencoesAbertas, cadeiraEmManutencao: cadeiraEmManutencao,
    cadeirasOperantes: cadeirasOperantes, historicoCadeira: historicoCadeira,
    ocorrenciasDoDia: ocorrenciasDoDia, ocorrenciasIntervalo: ocorrenciasIntervalo,
    datasDaRegra: datasDaRegra, statusOcorrencia: statusOcorrencia,
    janelaHoras: janelaHoras,
    ehIntegral: ehIntegral, quantidadeDe: quantidadeDe, cadeirasDe: cadeirasDe,
    textoCadeiras: textoCadeiras,
    disponibilidade: disponibilidade, mapaDeCadeiras: mapaDeCadeiras,
    podeGerirCadeiras: podeGerirCadeiras, limiteDeCadeiras: limiteDeCadeiras,
    alterarCadeiras: alterarCadeiras, editarReserva: editarReserva,
    nomeNaCadeira: nomeNaCadeira, registrarNomeNaCadeira: registrarNomeNaCadeira,
    criarRecorrencia: criarRecorrencia, criarPontual: criarPontual,
    exigirAprovacao: exigirAprovacao, situacaoDe: situacaoDe,
    rotuloPedido: rotuloPedido,
    pedidosPendentes: pedidosPendentes, meusPedidos: meusPedidos,
    aprovarPedido: aprovarPedido, recusarPedido: recusarPedido,
    retirarPedido: retirarPedido,
    cancelarOcorrencia: cancelarOcorrencia, encerrarRecorrencia: encerrarRecorrencia,
    restaurarExcecao: restaurarExcecao,
    editarEncontro: editarEncontro, desfazerAlteracao: desfazerAlteracao,
    encontroComoReserva: encontroComoReserva, excecaoEm: excecaoEm, ocorreEm: ocorreEm,
    encontroDaExcecao: encontroDaExcecao, alteracaoAtiva: alteracaoAtiva,
    encontrosAlteradosDe: encontrosAlteradosDe,
    estaExcluida: estaExcluida, rotuloReserva: rotuloReserva, reservaPorId: reservaPorId,
    recorrenciasAtivas: recorrenciasAtivas, pontuaisAtivas: pontuaisAtivas,
    reservasExcluidas: reservasExcluidas,
    excluirReserva: excluirReserva, recuperarReserva: recuperarReserva,
    atribuicoesDa: atribuicoesDa, atribuicaoDaCadeira: atribuicaoDaCadeira,
    abrirManutencao: abrirManutencao, encerrarManutencao: encerrarManutencao,
    calcularImpacto: calcularImpacto,
    salvarDisciplina: salvarDisciplina, excluirDisciplina: excluirDisciplina,
    atualizarClinica: atualizarClinica, atualizarParametros: atualizarParametros,
    atualizarSemestre: atualizarSemestre,
    estruturaPendente: estruturaPendente, provisionarEstrutura: provisionarEstrutura,
    estruturaFaltando: estruturaFaltando, completarEstrutura: completarEstrutura,
    horasSemana: horasSemana, horasPorClinica: horasPorClinica,
    horasPorAgrupamento: horasPorAgrupamento, horasPorDisciplina: horasPorDisciplina,
    cadeirasHoraPorClinica: cadeirasHoraPorClinica, horasDeUso: horasDeUso,
    fimDaSemana: fimDaSemana,
    emAndamento: emAndamento, cadeirasEmUsoAgora: cadeirasEmUsoAgora, totalCadeiras: totalCadeiras,
    rotuloTipoAtividade: rotuloTipoAtividade, rotuloCategoriaManutencao: rotuloCategoriaManutencao
  };
})(window);
