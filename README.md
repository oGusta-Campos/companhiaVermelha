# Companhia Vermelha — servidor local

Este projeto mantém as páginas públicas acessíveis sem login e acrescenta uma área administrativa local. Requer Node.js 24 ou superior.

## Instalação e execução

Abra o terminal nesta pasta do projeto e instale as dependências:

```powershell
npm install
```

Inicie com:

```powershell
npm start
```

Ou, sem o script npm:

```powershell
node server.js
```

O servidor informa no terminal o endereço aberto. Por padrão, o site fica em <http://127.0.0.1:3000/>. Pressione `Ctrl+C` no terminal para encerrar.

Se a porta 3000 já estiver ocupada, use outra no PowerShell:

```powershell
$env:PORT=3001; npm start
```

## Acessos

- As páginas públicas não exigem login.
- O formulário de acesso fica em <http://127.0.0.1:3000/login.html>.
- O painel fica em <http://127.0.0.1:3000/admin> e exige perfil de administrador.
- Login padrão do administrador: usuário `admin`, senha `admin123`. A senha é simples de propósito, porque o site é só um teste. Para usar outra, defina a variável `ADMIN_PASSWORD` antes de iniciar. A senha padrão só vale quando o banco ainda não tem administrador; num banco antigo, apague `data/companhia-vermelha.sqlite` para recriá-lo.
- Depois de entrar como admin, use a área de usuários para criar acessos comuns ou outros administradores. O botão “Apagar” exclui uma conta após confirmação e encerra seu acesso. Sua própria conta e o último administrador ficam protegidos.
- No painel, escolha entre Destinos e Caderno Vermelho para adicionar, editar ou apagar cards. A imagem deve ser um caminho de arquivo já existente em `public/assets/images/` (informado como `assets/images/...`); esta versão não tem upload.

## Chat e FAQ

- O balão vermelho no canto inferior direito abre um chat. O visitante escreve sem precisar de login e acompanha o status: **enviada**, **aguardando um administrador** e **respondida**. Quando chega uma resposta, o balão mostra um número e aparece um aviso na tela. A conversa fica salva no navegador do visitante.
- No painel (`/admin`), a seção **Mensagens do chat** lista as conversas, com as que aguardam resposta primeiro. Ali o administrador responde ou encerra uma conversa. A lista se atualiza sozinha a cada 15 segundos.
- A página `faq.html` reúne as perguntas frequentes, com busca, filtro por tema e links diretos para cada pergunta (ex.: `faq.html#visto`). A página de contato agora mostra os três caminhos de atendimento: chat, formulário de planejamento e FAQ.
- No Vercel, o banco é temporário (veja abaixo), então as conversas do chat também podem sumir quando uma nova instância sobe.

## Dados locais

O SQLite é criado em `data/companhia-vermelha.sqlite`, com os cards iniciais copiados de `data/seed-cards.json`. O banco e os arquivos auxiliares são ignorados pelo Git para não publicar senhas nem conteúdo criado localmente. As senhas são armazenadas em hash. O login fica num cookie assinado (`companhia.sid`, válido por 4 horas e renovado enquanto o painel está em uso); o servidor confere a assinatura e se a conta ainda existe no banco a cada requisição. Rodando localmente sem `SESSION_SECRET`, reiniciar o servidor encerra os logins.

As senhas de usuários comuns e administradores criados pelo painel não têm regra de tamanho ou composição. O campo também pode ficar vazio.

Ao rodar localmente, o servidor escuta somente em `127.0.0.1`. Para publicar na internet, veja a seção sobre o Vercel acima.

## Estrutura

- `public/`: páginas públicas, CSS, JavaScript e imagens (no Vercel, servidos direto pela CDN).
- `admin/admin.html`: painel, entregue só pelo servidor depois do login de administrador.
- `server.js` e `server/`: servidor Express, autenticação e banco SQLite.

## Publicação no Vercel

O `server.js` detecta o Vercel (variável `VERCEL`) e, nesse caso, exporta o app Express em vez de abrir uma porta e grava o SQLite no diretório temporário, porque o restante do disco da função é somente leitura.

Opcionalmente, defina em *Project Settings → Environment Variables*:

- `ADMIN_PASSWORD`: troca a senha padrão `admin123` do usuário `admin`.
- `SESSION_SECRET` (recomendado): texto aleatório longo para assinar o cookie de login. Todas as cópias da função usam o mesmo valor, então o login vale em qualquer uma delas. Sem essa variável, o segredo é derivado da senha do admin.

Limitações no Vercel: o banco temporário é recriado a partir de `data/seed-cards.json` sempre que uma nova instância sobe, então cards, usuários e conversas do chat criados pelo painel não são permanentes e podem não aparecer em todas as cópias da função ao mesmo tempo. O login do `admin` funciona em todas as cópias. Para um painel com dados permanentes, use um banco externo ou hospede o servidor em um serviço com disco persistente.

## Testes

```powershell
npm test
```
