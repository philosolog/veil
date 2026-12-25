'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  findSecretRanges,
  isFileIncluded,
  matchesFilePattern,
  matchesKey,
  nextRevealedLines
} = require('../src/core');

test('click inside a secret reveals its line until the cursor leaves', () => {
  const secrets = [{ start: 8, end: 13 }];
  const clicked = nextRevealedLines(new Set(), [{ line: 0, offset: 13 }], secrets);
  assert.deepEqual([...clicked], [0]);
  assert.deepEqual([...nextRevealedLines(new Set(), [{ line: 0, offset: 2 }], secrets)], []);
  assert.deepEqual([...nextRevealedLines(new Set(), [{ line: 0, offset: 10 }], [])], []);
  assert.deepEqual([...nextRevealedLines(clicked, [{ line: 0, offset: 20 }], [])], [0]);
  assert.deepEqual([...nextRevealedLines(clicked, [{ line: 1, offset: 30 }], [])], []);
});

test('empty include list protects no files', () => {
  assert.equal(isFileIncluded('.env', []), false);
});

test('only matching files are included', () => {
  const includes = ['**/.env*', 'config/secrets.json'];
  assert.equal(isFileIncluded('.env', includes), true);
  assert.equal(isFileIncluded('apps/web/.env.local', includes), true);
  assert.equal(isFileIncluded('config/secrets.json', includes), true);
  assert.equal(isFileIncluded('config/public.json', includes), false);
  assert.equal(isFileIncluded('src/app.ts', includes), false);
});

test('exclude patterns always win', () => {
  assert.equal(
    isFileIncluded('fixtures/.env.example', ['**/.env*'], ['**/*.example']),
    false
  );
});

test('filename-only patterns match at any depth', () => {
  assert.equal(matchesFilePattern('apps/api/secrets.yaml', 'secrets.yaml'), true);
  assert.equal(matchesFilePattern('apps/api/public.yaml', 'secrets.yaml'), false);
});

test('key matching is case insensitive and wildcard aware', () => {
  assert.equal(matchesKey('database_password', ['*PASSWORD*']), true);
  assert.equal(matchesKey('PORT', ['*PASSWORD*']), false);
});

test('finds secret values without masking quotes, commas, or comments', () => {
  const text = [
    'API_KEY="alpha" # keep comment',
    'PORT=3000',
    '"accessToken": "beta",',
    'database_password: gamma // keep comment'
  ].join('\n');
  const ranges = findSecretRanges(text, ['*KEY*', '*TOKEN*', '*PASSWORD*']);
  assert.deepEqual(ranges.map((range) => text.slice(range.start, range.end)), [
    'alpha',
    'beta',
    'gamma'
  ]);
});

test('excluded keys remain visible', () => {
  const text = 'PUBLIC_API_KEY=visible\nPRIVATE_API_KEY=hidden';
  const ranges = findSecretRanges(text, ['*KEY*'], ['PUBLIC*']);
  assert.deepEqual(ranges.map((range) => text.slice(range.start, range.end)), ['hidden']);
});

// Values to hide contain "zz" and a digit; text that must stay visible contains "vis".
const DEFAULT_KEYS = require('../package.json').contributes.configuration.properties['veil.keys.include'].default;
const MASKING_CASES = [
  ['crlf', '.env', 'API_KEY=zz1\r\nPORT=vis\r\nB_KEY="zz2"\r\n'],
  ['bom', '.env', '\uFEFFAPI_KEY=zz1'],
  ['cr-only', '.env', 'API_KEY=zz1\rPORT=vis\rB_KEY=zz2'],
  ['pem quoted', '.env', 'PRIVATE_KEY="-----BEGIN zz0-----\nzz1\nzz2==\n-----END zz3-----"\nPORT=vis'],
  ['pem unquoted', '.env', 'PRIVATE_KEY=-----BEGIN zz0-----\nzz1\nzz2==\n-----END zz3-----\nPORT=vis'],
  ['single multi', '.env', "A_KEY='zz1\nzz2'\nPORT=vis"],
  ['backtick multi', '.env', "A_KEY=`zz1\nzz2`\nPORT=vis"],
  ['unclosed typing', '.env', 'A_KEY="zz1\nzz2\nPORT=vis'],
  ['escaped quote multi', '.env', 'A_KEY="zz1\\"zz2\nzz3"\nPORT=vis'],
  ['json value', '.env', 'A_KEY={"a":"zz1","b":"zz2"}\nPORT=vis'],
  ['quoted json value', '.env', "A_KEY='{\"a\":\"zz1\"}'\nPORT=vis"],
  ['bracket value', '.env', 'A_PASSWORD=[zz1\nPORT=vis'],
  ['hash first', '.env', 'A_PASSWORD=#zz1'],
  ['hash/eq inside', '.env', 'A_PASSWORD=zz1#zz2=zz3 # vis'],
  ['slashes', '.env', 'A_PASSWORD=zz1 //zz2'],
  ['commented', '.env', '# API_KEY=zz1\n#API_KEY=zz2\nPORT=vis # OLD_KEY=zz3'],
  ['embedded json', '.env', 'CONFIG={"n":"vis","apiKey":"zz1"}\nC2=\'{"apiKey":"zz2","n":"vis"}\''],
  ['embedded esc json', '.env', 'CONFIG="{\\"apiKey\\":\\"zz1\\"}"'],
  ['shell inline', 'a.sh', 'FOO=vis API_KEY=zz1 cmd\ndeclare -x B_KEY=zz2\nexport A=vis C_KEY=zz3'],
  ['shell cont', 'a.sh', 'A_KEY=zz1\\\nzz2\\\nzz3\nPORT=vis'],
  ['shell midquote', 'a.sh', 'A_KEY=zz1"zz2\nzz3"\nPORT=vis'],
  ['+=', 'a.sh', 'A_KEY+=zz1'],
  ['props cont', 'a.properties', 'a.password=zz1\\\n   zz2\nport=vis'],
  ['props hash', 'a.properties', 'a.password=zz1 #zz2 //zz3'],
  ['props array', '.npmrc', 'tokens[]=zz1\n//registry.example/:_authToken=zz2'],
  ['json 1line', 'a.json', '{"apiKey":"zz1","name":"vis","token":"zz2"}'],
  ['json second', 'a.json', '{\n "name":"vis","apiKey":"zz1"\n}'],
  ['json array', 'a.json', '{"tokens":["zz1","zz2"],"n":["vis"]}'],
  ['json array ml', 'a.json', '{\n"tokens":[\n"zz1",\n"zz2"\n],\n"n":"vis"}'],
  ['json nested', 'a.json', '{"credentials":{"user":"zz1","p":{"q":["zz2",7]}},"n":"vis"}'],
  ['json newline value', 'a.json', '{"apiKey":\n  "zz1",\n"n":"vis"}'],
  ['json esc', 'a.json', '{"apiKey":"zz1\\"zz2, } zz3","n":"vis"}'],
  ['json esc key', 'a.json', '{"api\\u004bey":"zz1"}'],
  ['json commented', 'a.jsonc', '{\n// "apiKey": "zz1",\n/* "apiKey": "zz2" */\n"n":"vis"}'],
  ['json unclosed', 'a.json', '{"apiKey":"zz1\n,"n":"vis"}'],
  ['json5', 'a.json5', "{apiKey:'zz1',n:'vis'}"],
  ['json crlf', 'a.json', '{\r\n "apiKey": "zz1",\r\n "n": "vis"\r\n}'],
  ['yaml list', 'a.yaml', '- password: zz1\n  name: vis\n- - token: zz2'],
  ['yaml block', 'a.yaml', 'password: |\n  zz1\n\n  zz2: zz3\nname: vis'],
  ['yaml fold tag', 'a.yaml', 'a:\n  password: !vault |-  # c\n    zz1\n    zz2\n  name: vis'],
  ['yaml block crlf', 'a.yaml', 'password: >\r\n  zz1\r\n  zz2\r\nname: vis\r\n'],
  ['yaml plain multi', 'a.yaml', 'password: zz1\n  zz2\nname: vis'],
  ['yaml next line', 'a.yaml', 'password:\n  zz1\nname: vis'],
  ['yaml seq', 'a.yaml', 'tokens:\n- zz1\n- "zz2"\nname: vis'],
  ['yaml seq ind', 'a.yaml', 'x:\n  tokens:\n    - zz1\n  name: vis'],
  ['yaml nested', 'a.yaml', 'credentials:\n# note\n  user: zz1\n  deep:\n    a: zz2\nname: vis'],
  ['yaml nested block', 'a.yaml', 'credentials:\n  cert: |\n    zz1: zz2\nname: vis'],
  ['yaml flow', 'a.yaml', 'tokens: [zz1, "zz2"]\nx: {apiKey: zz3, n: vis}\nname: vis'],
  ['yaml flow url', 'a.yaml', 'tokens: [https://zz1:zz2@h]\nname: vis'],
  ['yaml flow ml', 'a.yaml', 'tokens: [\n  zz1,\n  zz2 ]\nname: vis'],
  ['yaml quoted ml', 'a.yaml', 'password: "zz1\n  zz2"\nname: vis'],
  ['yaml single dbl', 'a.yaml', "password: 'zz1''zz2\n  zz3'\nname: vis"],
  ['yaml key space', 'a.yaml', 'secret thing: zz1\nname: vis'],
  ['compose env', 'a.yml', 'environment:\n  - DB_PASSWORD=zz1\n  - "API_KEY=zz2"\n  - PORT=vis'],
  ['yaml commented', 'a.yaml', '# password: zz1\n# token: |\n#   zz2\nname: vis'],
  ['yaml script', 'a.yaml', 'run: |\n  export API_KEY=zz1\nname: vis'],
  ['toml triple', 'a.toml', 'secret = """\nzz1\nzz2"""\nn = "vis"'],
  ['toml triple lit', 'a.toml', "secret = '''zz1\nzz2'''\nn = \"vis\""],
  ['toml arr', 'a.toml', 'tokens = ["zz1",\n  "zz2", # c\n]\nn = "vis"'],
  ['toml inline', 'a.toml', 'db = { user = "vis", password = "zz1" }\nn = "vis"'],
  ['toml table', 'a.toml', '[credentials]\nuser = "zz1"\n[other]\nn = "vis"'],
  ['toml dotted', 'a.toml', 'a."api_key" = "zz1"\na . password = "zz2"'],
  ['two per line', '.env', 'A_KEY="zz1" B_KEY="zz2"'],
  ['digit key', '.env', '2FA_SECRET=zz1'],
  ['k8s key', 'a.yaml', 'example.com/api-key: zz1\nname: vis'],
  ['yaml flow apostrophe', 'a.yaml', "x: [it's, b]\npassword: zz1\ny: ['vis']"],
  ['flow stray quote', 'a.yaml', 'x: ["abc]\npassword: zz1\ny: "vis"]'],
  ['toml string table', 'a.toml', '[credentials]\na = """\n[foo]\n"""\nb = "zz1"'],
  ['toml arr table', 'a.toml', '[credentials]\na = [\n["zz1"],\n["zz2"]\n]\nb = "zz3"'],
  ['bash array', 'a.sh', 'A_KEYS=(zz1\n zz2)\nPORT=vis'],
  ['bash heredoc', 'a.sh', 'A_KEY="$(cat <<EOF\nzz1\nEOF\n)"\nPORT=vis'],
  ['bash concat', 'a.sh', "A_KEY='zz0'\"zz1\nzz2\"\nPORT=vis"],
  ['bash crlf cont', 'a.sh', 'A_KEY=zz1\\\r\nzz2\r\nPORT=vis'],
  ['embedded multi', '.env', 'FOO=vis API_KEY="zz1\nzz2"\nPORT=vis'],
  ['yaml comment after block', 'a.yaml', 'password: |\n  zz1\n  # zz2\n# vis\nname: vis'],
  ['yaml commented item', 'a.yaml', 'tokens:\n  # vis note\n  # - zz1\n  - zz2\n'],
  ['yaml flow comment', 'a.yaml', 'x: {a: vis} # API_KEY: zz1'],
  ['yaml seq ml quote', 'a.yaml', 'tokens:\n  - "zz1\n    zz2"\n  - zz3\nname: vis'],
  ['yaml pem', 'a.yaml', 'private_key: "-----BEGIN zz0-----\n  zz1\n  -----END zz2-----"\nname: vis'],
  ['yaml flow item', 'a.yaml', 'tokens:\n  - {a: zz1, b: [zz2]}\n  - zz3\nname: vis'],
  ['yaml excl', 'a.yaml', 'x:\n  - password: |\n      zz1\n    name: vis\n  - vis'],
  ['no ext yaml', 'creds', 'password: |\n  zz1\nname: vis'],
  ['json array root', 'a.json', '[{"apiKey":"zz1"},{"n":"vis"}]'],
  ['colon before key', 'a.properties', 'auth:api_key=zz1'],
  ['quoted subscript', 'a.sh', "CONF['api_key']=\"zz1\"\nCONF[api-key]=zz2\nPORTS[0]=vis"],
  ['json comment before colon', 'a.jsonc', '{"apiKey" /* c */ : "zz1", "n": "vis"}'],
  ['toml unclosed above', 'a.toml', 'x = [1\napi_keys = [\n  "zz1"\n]\nn = "vis"'],
  ['yaml doubled quote', 'a.yaml', "password: 'zz1''\nzz2'\nname: vis"],
  ['value starts with slashes', 'creds', 'API_KEY = //zz1'],
  ['yaml unclosed item', 'a.yaml', 'tokens:\n  - [zz1\n  - zz2\n'],
  ['backtick with hash', '.env', 'API_KEY=`zz1 #zz2`\nPORT=vis'],
  ['yaml flow url query', 'a.yaml', 'credentials: {endpoint: https://zz1/p?a=zz2}\nx: [API_KEY=zz3, vis]'],
  ['json star comment', 'a.jsonc', '{"apiKey" /* * vis */ : "zz1"}'],
  ['json5 hex key', 'a.json5', "{'api\\x4bey': 'zz1'}"],
  ['yaml words block', 'a.yaml', 'private credentials: |\n  zz1\n  zz2\nname: vis'],
  ['shell backtick', 'a.sh', 'A_KEY=`echo\nzz1`\nPORT=vis'],
  ['heredoc bracket', 'a.sh', 'A_KEY=$(cat <<EOF\nzz1)\nzz2"\nEOF\n)\nPORT=vis'],
  ['pem in comment', '.env', 'API_KEY=zz1 # -----BEGIN example\nPORT=vis'],
  ['yaml block hash', 'a.yaml', 'password: |\n  #zz1\n  ;zz2\nname: vis'],
  ['yaml forced flow item', 'a.yaml', 'credentials:\n  - {region: zz1, id: zz2}\nname: vis'],
  ['later key continues', '.env', 'A_KEY=zz1 B_KEY="zz2\nzz3"\nPORT=vis'],
  ['yaml quoted key no space', 'a.yaml', 'x: {"password":zz1,"n":vis}\ncredentials: {"vis":zz2}'],
  ['yaml header comment', 'a.yaml', 'password: # API_KEY=zz1\n  zz2\ntoken: | # OLD_KEY=zz3\n  zz4\nname: vis'],
  ['brace group', 'conf', '{ API_KEY="zz1\nzz2" }'],
  ['toml array table first', 'conf', '[[x]]\npassword = """\nzz1"""\nn = "vis"'],
  ['toml sub table', 'a.toml', '["credentials"]\na = "zz1"\n[credentials.db]\nb = "zz2"\n[n]\nc = "vis"'],
  ['json two comments', 'a.jsonc', '{"name": "vis" /* a */, "apiKey" /* b */ : "zz1"}'],
  ['json comment secret', 'a.jsonc', '{"name" // API_KEY=zz1\n: "vis", "n" /* * API_KEY=zz2 */ : "vis"}'],
  ['yaml flow item words', 'a.yaml', 'x: [API_KEY="zz1 zz2, zz3", vis]\ny: [B_KEY=zz4 zz5, vis]'],
  ...['.env', '.env.local', 'creds'].flatMap((file) => ['\n', '\r\n'].flatMap((eol) => ['<<EOF', "<<'EOF'", '<<-EOF'].flatMap((mark) => {
    const end = mark === '<<-EOF' ? '\tEOF' : 'EOF';
    const name = `${JSON.stringify(eol)} ${mark}`;
    return [
      [`heredoc ${name}`, file, ['PORT=vis', `A_KEY=$(cat ${mark}`, 'zz1)', 'part="zz2"', ' EOF', 'zz3', end, ')', 'PORT=vis'].join(eol)],
      [`quoted heredoc ${name}`, file, [`A_KEY="$(cat ${mark}`, 'part="zz1"', '', '# zz2', end, ')"', 'PORT=vis'].join(eol)],
      [`heredoc without end ${name}`, file, [`export A_KEY=$(cat ${mark}`, 'zz1)', 'part=zz2', ' EOF', 'more=zz3'].join(eol)]
    ];
  }))),
  ['heredoc below its substitution', '.env', 'A_KEY=$(\n  cat <<EOF\nzz1)\npart=zz2\nEOF\n)\nPORT=vis'],
  ['heredoc in backticks', 'creds', 'A_KEY=`cat <<EOF\nzz1`\npart=zz2\nEOF\n`\nPORT=vis'],
  ...['.env', 'creds'].map((file) => ['values with <<', file, [
    'A_KEY=zz1<<EOF', 'PORT=vis', 'B_KEY="zz2 << zz3"', 'PORT=vis', 'C_KEY=<<zz4', 'PORT=vis', "D_KEY='$(zz5 <<EOF'", 'PORT=vis',
    'E_KEY=$((1 << 2))', 'PORT=vis', 'F_KEY=$(cat <<< zz6)', 'PORT=vis', 'G_KEY=zz7 # $(cat <<EOF', 'PORT=vis', 'H_KEY="zz8$(date) <<"', 'PORT=vis', 'I_KEY="\\$(zz9 <<x"', 'PORT=vis', 'J_KEY="$(echo zz0)"\'<<X\'', 'PORT=vis'
  ].join('\n')]),
  ['literal heredoc mark', 'a.sh', 'A_KEY="zz0 <<MARKER\npart=zz1\nend"\nPORT=vis'],
  ['heredoc hyphen', 'a.sh', 'A_KEY=$(cat <<EOF-TEXT\npart=zz1)\nq=zz2\nEOF-TEXT\n)\nPORT=vis'],
  ['json array escape', 'creds', '["a\\"b",{"credentials":{"login":"zz1"}}]'],
  ['heredoc spaced mark', 'a.sh', "A_KEY=$(cat <<'END MARKER'\nzz1)\nzz2\nEND MARKER\n)\nPORT=vis"],
  ['here-strings first', 'a.sh', `A_KEY=$(${'cat <<<x;'.repeat(60)})\nB_KEY=$(cat <<EOF\nzz1)\nzz2\nEOF\n)\nPORT=vis`],
  ['doubled quote, no extension', 'creds', "x: [API_KEY='zz1''zz2']\nname: vis"],
  ['two heredocs', 'a.sh', "A_KEY=$(cat <<'FIRST END' <<SECOND\npart=zz1\nFIRST END\npart=zz2)\npart=zz3\nSECOND\n)\nPORT=vis"],
  ['heredoc indented mark', 'a.sh', "A_KEY=$(cat <<'END MARKER'\n\"\n  END MARKER\n)\npart=zz1\nEND MARKER\n)\nPORT=vis"],
  ['heredoc tab mark', 'a.sh', 'A_KEY=$(cat <<-EOF\n\tpart=zz1)\n\tEOF\n)\nPORT=vis'],
  ['heredoc mark with bracket', 'a.sh', 'A_KEY=$(cat <<EOF\npart=zz1\nEOF)\nPORT=vis'],
  ['heredoc after bracket', 'a.sh', 'A_KEY=$(cat <<EOF)\npart=zz1\nEOF\nPORT=vis'],
  ['shift is no heredoc', 'a.sh', 'A_KEY=$((1 << 2))\nPORT=vis'],
  ...["'EOF", '"EOF', "EOF'", 'EOF"', "'EOF\"", 'EO', '\\EOF', "'", ''].flatMap((mark) => [
    [`heredoc mark while typing: ${mark}`, 'a.sh', `A_KEY=$(cat <<${mark}\npart=zz1)\n\npart=zz2\nEOF\n)`],
    [`quoted heredoc mark while typing: ${mark}`, 'a.sh', `A_KEY="$(cat <<${mark}\npart=zz1)"\n\npart=zz2\nEOF\n)"`]
  ]),
  ['joined quotes, no extension', 'creds', "A_KEY='zz1''\npart=zz2\nzz3'\nPORT=vis"],
  ['yaml final quotes, no extension', 'creds', "password: 'zz1''\n  zz2'\nname: vis"],
  ['yaml flow after json-like list', 'creds', '["a\\"b",\n{password: https://zz1/p?q=zz2, name: vis}]'],
  ['json neighbour comments', 'a.jsonc', '{"name" /* API_KEY=zz1 */ /* vis */ : "vis"}'],
  ['yaml flow stray item quote', 'a.yaml', 'x: [LABEL="vis, {"password":zz1}, two"]'],
  ['yaml script backtick', 'a.yaml', 'run: |\n  API_KEY=zz1`printf %s ${VAR:-one #zz2}`\nname: vis'],
  ['heredoc mark with a quote', 'a.sh', `A_KEY=$(cat <<'END"TAG'\nzz1\nENDTAG\n)\npart=zz2\nEND"TAG\n)\nPORT=vis`],
  ['heredoc without end after bracket', 'a.sh', 'A_KEY=$(cat <<EOF)\nzz1\npart=zz2\n  EOF'],
  ['heredoc sign ends the file', 'a.sh', 'A_KEY="$(cat\npart=zz1)<<EOF"'],
  ['heredoc between quoted brackets', 'a.sh', "A_KEY=$(printf '%s' '(('; cat <<EOF; printf '%s' '))'\n)\npart=zz1\nEOF\n)\nPORT=vis"],
  ['quoted heredoc between quoted brackets', 'a.sh', "A_KEY=\"$(printf '((' ; cat <<EOF; printf '))'\nzz1\"\npart=zz2\nEOF\n)\"\nPORT=vis"],
  ['heredoc between escaped brackets', 'a.sh', 'A_KEY=$(echo \\(\\(; cat <<EOF; echo \\)\\)\n)\npart=zz1\nEOF\n)\nPORT=vis'],
  ['heredoc in a double subshell', 'a.sh', 'A_KEY=$((cat <<EOF) | (cat))\n)\npart=zz1\nEOF\nPORT=vis'],
  ['heredoc inside arithmetic', 'a.sh', 'A_KEY=$(( $(cat <<EOF\n1)\npart=zz1\nEOF\n) << 1 ))'],
  ['unclosed substitution', 'a.sh', 'A_KEY="$(cat \'\npart=zz1)"\npart=zz2'],
  ['missing last quote after a substitution', 'a.sh', 'A_KEY="$(cat <<EOF\npart=zz1\nEOF\n)\npart=zz2'],
  ['quoted sign in a substitution', 'a.sh', 'A_KEY="$(cat \'<<EOF\'\npart=zz1)"\npart=zz2\nEOF\n)"'],
  ['shift after nested brackets', 'a.sh', 'A_KEY=$(( ((1+2)) << 3 ))\nPORT=vis\nB_KEY="$(( (1+(2)) << 3 ))"\nPORT=vis'],
  ['escapes in a heredoc mark', 'a.sh', 'A_KEY=$(cat <<"END\\$TAG"\npart=zz1)\nEND$TAG\n)\nPORT=vis\nB_KEY=$(cat <<"E\\TAG"\nETAG\n)\npart=zz2\nE\\TAG\n)\nPORT=vis'],
  ['nested quotes in a substitution', 'a.sh', 'A_KEY="$(echo "zz1\npart=zz2")"\nPORT=vis'],
  ['plus signs in arithmetic', 'a.sh', 'A_KEY=$(echo $((1+2+3))\nprintf zz1\n)\nPORT=vis'],
  ['hash after a substitution', 'a.sh', 'A_KEY=$(printf zz0)#"zz1\nzz2"\nPORT=vis'],
  ['shift after a quoted word', 'a.sh', "A_KEY=$(( $(printf '%s' 2) << 3 ))\nPORT=vis\nB_KEY=\"zz1\n3\nzz2\"\nPORT=vis"],
  ['comment after a subshell', 'a.sh', 'A_KEY=$( (echo hi)# note )\n  printf zz1\n)\nPORT=vis'],
  ...['.env', 'creds'].flatMap((file) => [
    ['heredoc below a comment', file, 'A_KEY="$( # note\n  cat <<EOF\npart="zz0"\nzz1\nEOF\n)"\nPORT=vis'],
    ['heredoc below a command', file, 'A_KEY="$(echo; cat \\\n  <<EOF\npart="zz0"\nzz1\nEOF\n)"\nPORT=vis'],
    ['note with <<', file, 'A_KEY=$(printf zz1) # << vis\nPORT=vis']
  ]),
  ...['.env', 'creds', 'a.sh'].map((file) =>
    ['second value with joined quotes', file, 'export MODE=vis A_KEY="zz0""$(cat <<EOF\nzz1\nEOF\n)"\nPORT=vis']),
  ...['.env', 'creds', 'a.sh'].map((file) =>
    ['quoted hash in a substitution', file, 'A_KEY="$(printf "zz0 #zz1")" # vis\nPORT=vis']),
  ...['.env', 'creds'].flatMap((file) => [
    ['heredoc after many literal values', file, `${'B_KEY=zz0$(x\n'.repeat(60)}A_KEY=$(cat <<EOF\nzz1\nEOF\n)`],
    ['substitution over two lines', file, 'A_KEY="$(echo "zz0\npart=zz1")"\nPORT=vis'],
    ['literal backticks', file, 'A_KEY=zz0`a\nPORT=vis\nB_KEY=zz1`b\nPORT=vis'],
    ['note after a heredoc', file, 'A_KEY="$(\n  cat <<EOF\nzz1\nEOF\n)" # vis\nPORT=vis']
  ]),
  ['extglob before a hash', 'a.sh', 'A_KEY=$(printf @(one|two)#tag)\nPORT=vis'],
  ...['.env', 'creds', 'a.sh'].flatMap((file) => [
    ['joined quotes over two lines', file, 'export MODE=vis A_KEY="zz0""$(printf "\npart=zz1\n")"\nPORT=vis'],
    ['second value over two lines', file, 'export MODE=vis A_KEY="$(printf "\npart=zz1\n")"\nPORT=vis'],
    ['escaped space before a hash', file, 'A_KEY=$(cat <<EOF\nzz1\nEOF\n) \\ #zz2\nPORT=vis'],
    ['open quote after a heredoc', file, 'A_KEY=$(cat <<EOF\npart=zz1\nEOF\n)"zz2'],
    ['backtick after a quoted word', file, 'export MODE=vis A_KEY="zz0": `zz1'],
    ['joined line before a hash', file, 'A_KEY=$(cat <<EOF\nzz1\nEOF\n)\\\n#zz2\nPORT=vis']
  ]),
  ...['.env', 'creds', 'a.sh'].flatMap((file) => [
    ['default value after a substitution', file, 'export MODE=vis A_KEY="$(date)"${VAR:-zz1 zz2}\nPORT=vis'],
    ['default value with a hash', file, 'A_KEY=$(date <<<x)${VAR:-zz1 #zz2}\nPORT=vis'],
    ['non-breaking space after a substitution', file, 'export MODE=vis A_KEY="$(date)"zz1\u00a0zz2\nPORT=vis']
  ]),
  ...['.env', 'creds', 'a.sh'].flatMap((file) => [
    ['quoted hash after many open values', file, `A_KEY=$(cat <<'EOF'\n${'B_KEY="$(x"\n'.repeat(55)}EOF\n)\nA_KEY="$(printf "zz0 #zz1")"\nPORT=vis`],
    ['joined heredoc after many open values', file, `${'B_KEY=zz0$(x\n'.repeat(55)}# export MODE=dev A_KEY="zz1""$(cat <<EOF\nzz2\nEOF\n)"`],
    ['note after a joined line', file, `A_KEY=$(cat <<EOF\nzz1\nEOF\n) \\\n# ${file === 'a.sh' ? 'note' : 'vis'}\nPORT=vis`],
    ['note after a body with a brace', file, `A_KEY=$(cat <<EOF\n\${zz1}\nEOF\n) # ${file === 'a.sh' ? 'note' : 'vis'}\nPORT=vis`],
    ['note after a closed expansion', file, 'A_KEY=$(cat <<<zz0)${VAR:-zz1 #zz2} # vis\nPORT=vis'],
    ['key header inside joined quotes', file, 'export MODE=vis A_KEY="zz0""B_KEY=-----BEGIN zz1"\nPORT=vis'],
    ['assignment inside a heredoc', file, "A_KEY=$(cat <<'EOF'\nB_KEY=$(cat\n<<BOGUS zz1\nEOF\n)\nPORT=vis"],
    ['heredoc after a stray substitution', file, 'B_KEY="$(x"\n#A_KEY=$(cat <<EOF \n)\n)"\npart=zz1\nEOF'],
    ['hash after an escaped space', file, 'A_KEY=\\ #zz1\nPORT=vis'],
    ['value below its quote', file, 'A_KEY="\npart zz1\n"\nPORT=vis'],
    ['note in backticks', file, 'A_KEY=`date # zz0`\nPORT=vis'],
    ['heredoc in an open backtick', file, 'A_KEY=`cat <<EOF\npart=zz0\nEOF\npart=zz1'],
    ['escaped dollar', file, 'A_KEY="\\$(zz1"\nPORT=vis'],
    ['bracket in an expansion', file, 'A_KEY="$(echo ${X#(} zz1)"\nPORT=vis']
  ]),
  ['open quote before a setting', 'a.sh', 'A_KEY=$(cat <<EOF\npart=zz1\nEOF\n)"zz2\nPORT=vis\nMODE=vis'],
  ['assignment inside a key block', 'a.sh', 'A_KEY=-----BEGIN zz0-----\nB_KEY=$(zz1\n-----END zz2-----\nPORT=vis'],
  ['assignment in a heredoc after a comment', 'a.sh', 'A_KEY=$( (echo hi)# note )\n  cat <<EOF\nB_KEY=$(cat\n<<BOGUS zz1\nEOF\n)\nPORT=vis'],
  ['key inside an expansion', 'creds', ') A_KEY="zz" ${V:-a #zz1}zz2$((1<<x))'],
  ...['', '"'].map((quote) => [`open expansion before a joined line ${quote}`, 'a.sh', `A_KEY=${quote}\${\\\nuser:zz1\nPORT=vis`]),
  ['quoted part in an open expansion', 'a.sh', 'A_KEY=${X "zz0\nb=zz1"\nPORT=vis'],
  ['non-breaking space in a shell word', 'a.sh', 'A_KEY=\u00a0#zz0$(printf x)\nA_KEY=\u00a0#zz1\nA_KEY=a\u00a0#zz2\nPORT=vis'],
  ...['.env', 'creds', 'a.sh'].map((file) => ['commented heredoc after a heredoc', file, 'A_KEY=$(cat <<EOF\nzz0\nEOF\n) # B_KEY=$(cat <<TAG\npart=zz1\nTAG\n)\nPORT=vis']),
  ...['.env', 'creds', 'a.sh'].flatMap((file) => [
    ['assignment that starts in an expansion', file, 'echo "${A_KEY:=zz0 $(x) #zz1}"\nPORT=vis'],
    ...['', ' # note'].flatMap((note) => ['; ', ' '].map((gap) =>
      [`key after a finished value${gap}${note}`, file, `A_KEY=$(cat <<EOF\nzz0\nEOF\n)${gap}B_KEY=-----BEGIN PRIVATE KEY-----${note}\nzz1\n-----END PRIVATE KEY-----\nPORT=vis`])),
    ['quoted argument after a value', file, "A_KEY=$(cat <<EOF\nzz0\nEOF\n) printf 'literal B_KEY=$(cat <<TAG' # note\nPORT=vis"],
    ['quoted heredoc sign before a note', file, "A_KEY=$(cat <<EOF\nzz0\nEOF\n)'literal B_KEY=$(cat <<TAG' # note\nPORT=vis"],
    ['commented heredoc after a quoted one', file, "A_KEY=$(cat <<EOF\nzz0\nEOF\n)'literal B_KEY=$(cat <<TAG' # C_KEY=$(cat <<END\npart=zz1\nEND\n)\nPORT=vis"]
  ]),
  ...['B_KEY=zz0$(x', 'B_KEY="zz0$(x"', "B_KEY=it's$(zz0", 'B_KEY=$(zz0 $(x'].map((value) =>
    [`many literal substitutions before a closed one: ${value}`, '.env', `${`${value}\n`.repeat(3000)}PORT=vis\nLIST=(a)\nMODE=vis`]),
  ['many literal substitutions before a lone backtick', '.env', `${'B_KEY=zz0$(x\n'.repeat(3000)}PORT=vis\nLIST=(a)\nNOTE=vis\``],
  ['heredoc after a quoted key on a joined line', 'a.sh', "A_KEY=foo \\\n'C_KEY='abc\nD_KEY=$(cat <<TAG\n'\nzz2\nTAG\n)\nPORT=vis"],
  ['quoted key header on a joined line', 'a.sh', 'A_KEY=foo \\\n"C_KEY=-----BEGIN X \\\nfoo"\nPORT=vis'],
  ['quote before a key on a joined line', '.env', 'A_KEY=foo \\\n\'C_KEY=\'abc\nD_KEY=$(cat <<TAG\n\'\nzz2\nTAG\n)\nPORT=vis'],
  ['quote before a key on a joined line', 'creds', 'A_KEY=foo \\\n\'C_KEY=\'abc\nD_KEY=$(cat <<TAG\n\'\nzz2\nTAG\n)\nPORT=vis'],
  ['quote before a key on a joined line', 'a.sh', 'A_KEY=foo \\\n\'C_KEY=\'abc\nD_KEY=$(cat <<TAG\n\'\nzz2\nTAG\n)\nPORT=vis'],
  ['joined line that starts a substitution', '.env', 'A_KEY=x\\\nB_KEY=$(cat \nzz1)\nPORT=vis'],
  ['joined line that starts a substitution', 'creds', 'A_KEY=x\\\nB_KEY=$(cat \nzz1)\nPORT=vis'],
  ['joined line that starts a substitution', 'a.sh', 'A_KEY=x\\\nB_KEY=$(cat \nzz1)\nPORT=vis'],
  ['quote before a key after an unclosed quote', '.env', 'A_KEY=f"oo \\\n\'C_KEY=\'abc\nD_KEY=$(cat <<TAG\n\'\nzz2\nTAG\n)\nPORT=vis'],
  ['quoted key with a private key on a joined line', '.env', 'A_KEY=foo \\\n"B_KEY"=-----BEGIN PRIVATE KEY-----\nzz1\n-----END PRIVATE KEY-----\nPORT=vis'],
  ['quoted key with a private key on a joined line', 'creds', 'A_KEY=foo \\\n"B_KEY"=-----BEGIN PRIVATE KEY-----\nzz1\n-----END PRIVATE KEY-----\nPORT=vis'],
  ['quoted key with a private key on a joined line', 'a.sh', 'A_KEY=foo \\\n"B_KEY"=-----BEGIN PRIVATE KEY-----\nzz1\n-----END PRIVATE KEY-----\nPORT=vis'],
  ['key with a digit with a private key on a joined line', '.env', 'A_KEY=foo \\\n2FA_SECRET=-----BEGIN PRIVATE KEY-----\nzz1\n-----END PRIVATE KEY-----\nPORT=vis'],
  ['key with a digit with a private key on a joined line', 'creds', 'A_KEY=foo \\\n2FA_SECRET=-----BEGIN PRIVATE KEY-----\nzz1\n-----END PRIVATE KEY-----\nPORT=vis'],
  ['key with a digit with a private key on a joined line', 'a.sh', 'A_KEY=foo \\\n2FA_SECRET=-----BEGIN PRIVATE KEY-----\nzz1\n-----END PRIVATE KEY-----\nPORT=vis'],
  ['option with a private key on a joined line', '.env', 'A_KEY=foo \\\n--B_KEY=-----BEGIN PRIVATE KEY-----\nzz1\n-----END PRIVATE KEY-----\nPORT=vis'],
  ['option with a private key on a joined line', 'creds', 'A_KEY=foo \\\n--B_KEY=-----BEGIN PRIVATE KEY-----\nzz1\n-----END PRIVATE KEY-----\nPORT=vis'],
  ['option with a private key on a joined line', 'a.sh', 'A_KEY=foo \\\n--B_KEY=-----BEGIN PRIVATE KEY-----\nzz1\n-----END PRIVATE KEY-----\nPORT=vis'],
  ['key in an open quote with a private key on a joined line', '.env', 'A_KEY=foo \\\n"B_KEY=-----BEGIN PRIVATE KEY-----\nzz1\n-----END PRIVATE KEY-----"\nPORT=vis'],
  ['key in an open quote with a private key on a joined line', 'creds', 'A_KEY=foo \\\n"B_KEY=-----BEGIN PRIVATE KEY-----\nzz1\n-----END PRIVATE KEY-----"\nPORT=vis'],
  ['key in an open quote with a private key on a joined line', 'a.sh', 'A_KEY=foo \\\n"B_KEY=-----BEGIN PRIVATE KEY-----\nzz1\n-----END PRIVATE KEY-----"\nPORT=vis'],
  ['heredoc in a note right after a semicolon', '.env', 'A_KEY=$(cat <<EOF\nzz1\nEOF\n);# B_KEY=$(cat <<TAG\nzz2\nTAG\n)\nPORT=vis'],
  ['heredoc in a note right after a semicolon', 'creds', 'A_KEY=$(cat <<EOF\nzz1\nEOF\n);# B_KEY=$(cat <<TAG\nzz2\nTAG\n)\nPORT=vis'],
  ['heredoc in a note right after a semicolon', 'a.sh', 'A_KEY=$(cat <<EOF\nzz1\nEOF\n);# B_KEY=$(cat <<TAG\nzz2\nTAG\n)\nPORT=vis'],
  ['note after a substitution on a joined line', '.env', 'A_KEY=zz0\\\n$(printf "zz1\nzz2") # vis\nPORT=vis'],
  ['key on a middle joined line', 'a.sh', 'A_KEY=foo \\\n  B_KEY=-----BEGIN PRIVATE KEY----- \\\n  x\npart=zz1\n-----END PRIVATE KEY-----\nPORT=vis'],
  ['key on a joined line', 'a.sh', 'A_KEY=foo \\\n  B_KEY=-----BEGIN PRIVATE KEY-----\nzz1\n-----END PRIVATE KEY-----\nPORT=vis'],
  ['open expansion that ends the file', 'a.sh', 'A_KEY=${X "zz0\nb=zz1"'],
  ['quoted lines after a substitution', '.env', 'A_KEY=$(x)"zz0\npart=zz1"\nPORT=vis'],
  ['heredoc without end below its substitution', '.env', 'A_KEY=$(cat \\\n  - <<EOF\npart=zz1'],
  ['many literal substitutions', '.env', `${'B_KEY=zz0$(x\n'.repeat(3000)}PORT=vis`],
  ['commented heredoc in a substitution', '.env', 'A_KEY=$(cat <<EOF\nzz1\nEOF\n# B_KEY=$(cat <<BOGUS\n)\nPORT=vis'],
  ['backslash before a YAML comment', 'a.yaml', 'password: zz1\\ # vis'],
  ['comment after a non-breaking space', '.env', 'A_KEY=\u00a0# vis $(date)'],
  ['joined word that goes on below', '.env', 'export MODE=vis A_KEY="zz0"$(x)\\\nzz1\nPORT=vis'],
  ['value inside a guessed end', 'a.sh', "B_KEY=zz0 \\\n'part=x A_KEY=\"$(cat \\\nPORT=zz1\nzz2)"],
  ['value after a lone quote', '.env', "B_KEY='\nexport A_KEY=it's zz0 \\\n  zz1\nPORT=vis"],
  ['subshell in a subshell', 'a.sh', 'A_KEY=$( ( (echo zz0)\necho zz1))\nPORT=vis'],
  ['negated extglob before a hash', 'a.sh', 'A_KEY=$(printf !(one|zz1)#tag)\nPORT=vis'],
  ['two kinds of note', 'creds', 'A_KEY=$(printf zz1) // vis # vis\nPORT=vis'],
  ['shift before a line break', 'a.sh', 'A_KEY=$(echo $((1 << 2))\n)\nPORT=vis'],
  ['shift by a name', 'a.sh', 'A_KEY=$((1 << x))\necho vis\nB_KEY="$((1 << x))"\necho vis'],
  ['quoted heredoc sign', 'a.sh', 'A_KEY=$(echo "<<x"\n)\nPORT=vis\nB_KEY=$(echo "a << b" &&\n  echo zz1)\nPORT=vis'],
  ['toml note right after an array', 'a.toml', 'tokens = ["zz1"]# vis\nn = "vis"'],
  ['unicode key', '.env', 'clé_KEY=zz1'],
  // A colon or = inside a value under a secret key does not make its first part a key.
  ...['a.yaml', 'creds'].flatMap((file) => [
    ['quoted', "tokens:\n  - 'zz1: zz2'\n  - \"zz3:zz4\"\nname: vis"],
    ['plain', 'tokens:\n- zz1:zz2\n- zz3=zz4\n- zz5:zz6: zz7\nname: vis'],
    ['nested', "tokens:\n  - - zz1:zz2\n    - 'zz3: zz4'\n  - vis:\n      - zz5:zz6\nname: vis"],
    ['quoted parent key', "\"api tokens\":\n  - zz1:zz2\n'my secret':\n  - 'zz3: zz4'\nname: vis"],
    ['no list', "token:\n  zz1:zz2\npassword:\n  'zz3: zz4'\nname: vis"],
    ['commented', "# tokens:\n#   - zz1:zz2\n#   - 'zz3: zz4'\n#   - ['zz5: zz6']\n#   - !t [zz7: zz8]\nname: vis"],
    ['commented list on several lines', "# tokens: [\n#   'zz1: zz2',\n#   zz3:zz4\n# ]\n# x:\n#   token: [\n#   'zz5: zz6', # vis\n#   {zz7:zz8}\n#   ]\nname: vis"],
    ['commented list that stays open', "# tokens: [\n#   'zz1: zz2',\nname: vis\nx: [vis]"],
    ['before a note with a colon', 'tokens:\n  - zz1 # vis: note\nname: vis'],
    ['non-breaking space', 'tokens:\n  - zz1:\u00a0zz2\nname: vis'],
    ['# after a non-breaking space', 'tokens:\n  - zz1\u00a0#zz2\n  - [zz3]\u00a0#zz4\ntoken: [zz5\u00a0#zz6,#zz7, zz8] # vis\npassword: zz9\u00a0#zz0\nname: vis'],
    ['block text', 'tokens:\n  - |\n    zz1: zz2\n  - !t >2-  # vis\n   zz3: zz4\n  - - |\n     zz5: zz6\nname: vis'],
    ['block text below', 'token:\n    |\n  zz1: zz2\nname: vis'],
    ['several lines', "tokens:\n  - 'zz1: zz2\n    zz3: zz4'\n  - zz5:zz6\n    zz7: zz8\nname: vis"],
    ['tag', "tokens:\n  - !t 'zz1: zz2'\n  - &a !t [zz3:zz4]\ntoken:\n  !t \"zz5\n  zz6: zz7\"\nname: vis"],
    ['below an unusual key', "credentials:\n  a%: zz1:zz2\n  b%: |\n    zz3: zz4\n  : 'zz5: zz6'\n  c%: 'zz7\n  zz8: zz9'\nname: vis"],
    ['after a flow list', 'tokens:\n  - [zz1]zz2:zz3\n  - [zz4]#zz5\n  - [zz6] # vis\ntoken: [zz7]zz8:zz9 # vis\npassword: [zz1,\n  zz2]zz3:zz4\nx: [vis] vis\nname: vis'],
    ['flow', "tokens: [zz1:\"zz2\":zz3, zz3:'zz4', zz5:zz6, 'zz7: zz8']\nx: {token: zz9:\"zz0\", n: vis}\nname: vis"]
  ].map(([name, text]) => [`colon in a value, ${file}: ${name}`, file, text])),
];

for (const [name, fileName, text] of MASKING_CASES) {
  test(`masks every value: ${name}`, () => {
    const shown = [...text];
    for (const range of findSecretRanges(text, DEFAULT_KEYS, [], fileName)) {
      assert.doesNotMatch(text.slice(range.start, range.end), /[\r\n]/, 'a range spans lines');
      shown.fill('*', range.start, range.end);
    }
    const visible = shown.join('');
    assert.doesNotMatch(visible, /zz\d/);
    assert.equal(visible.split('vis').length, text.split('vis').length, visible);
  });
}

test('an excluded key inside a matching one stays visible', () => {
  for (const [fileName, text] of [
    ['a.json', '{"credentials":{"region":"vis","id":"zz1"}}'],
    ['a.yaml', 'credentials:\n  region: vis\n  id: zz1']
  ]) {
    const ranges = findSecretRanges(text, ['*CREDENTIAL*'], ['region'], fileName);
    assert.deepEqual(ranges.map((range) => text.slice(range.start, range.end)), ['zz1']);
  }
});

test('exclusions hold on shared lines, in collections and in block text', () => {
  for (const [fileName, text] of [
    ['.env', 'PRIVATE_KEY="zz1" PUBLIC_KEY="vis"'],
    ['a.yaml', 'credentials: {PUBLIC_KEY: vis,\n id: zz1}'],
    ['a.yaml', 'credentials:\n  - {PUBLIC_KEY: vis, id: zz1}'],
    ['a.yaml', 'PUBLIC_KEY: |-\n  api_key: vis\napi_key: zz1'],
    ['a.yaml', 'credentials:\n  - PUBLIC_KEY: vis\n    "PUBLIC_B": vis\n  -\n    PUBLIC_KEY: vis\n  - zz1'],
    ['a.yaml', 'credentials:\n  - PUBLIC_KEY: \u00a0vis\n  - zz1']
  ]) {
    const ranges = findSecretRanges(text, ['*KEY*', '*CREDENTIAL*'], ['PUBLIC*'], fileName);
    assert.deepEqual(ranges.map((range) => text.slice(range.start, range.end)), ['zz1'], text);
  }
});

test('an excluded key below an anchor stays visible', () => {
  const text = 'credentials:\n  - &a\n    PUBLIC_KEY: vis\n    id: zz1:zz2';
  const ranges = findSecretRanges(text, ['*CREDENTIAL*'], ['PUBLIC*'], 'a.yaml');
  assert.deepEqual(ranges.map((range) => text.slice(range.start, range.end)), ['&a', 'zz1:zz2']);
});

test('deeply nested expansions are read in reasonable time', () => {
  const started = Date.now();
  findSecretRanges(`A_KEY=${'${a'.repeat(40000)}"${'\n'.repeat(40000)}`, ['*KEY*'], [], 'a.sh');
  findSecretRanges(`A_KEY=${'`$('.repeat(2)}${'${a'.repeat(40000)}${'\n<<x'.repeat(40000)}`, ['*KEY*'], [], 'a.sh');
  assert.ok(Date.now() - started < 2000);
});

test('a note after a substitution leaves its quotes visible', () => {
  for (const fileName of ['.env', 'creds', 'a.sh']) {
    for (const note of ['# note', '# << note']) {
      const text = `A_KEY="$(date)" ${note}`;
      const ranges = findSecretRanges(text, ['*KEY*'], [], fileName);
      assert.deepEqual(ranges.map((range) => text.slice(range.start, range.end)), ['$(date)']);
    }
  }
});

test('an excluded key after a substitution stays visible if the end of the value is certain', () => {
  for (const fileName of ['.env', 'creds', 'a.sh']) {
    for (const start of ['', 'export MODE=vis ']) {
      const masked = (value) => {
        const text = `${start}A_KEY=${value} PUBLIC_KEY=vis`;
        const ranges = findSecretRanges(text, ['*KEY*'], ['PUBLIC*'], fileName);
        return ranges.map((range) => text.slice(range.start, range.end)).join();
      };
      assert.equal(masked('"$(date)"'), '$(date)');
      assert.equal(masked('"$(printf "one #two")"'), '$(printf "one #two")');
      assert.equal(masked('"$(date)"${VAR:-one two}'), '"$(date)"${VAR:-one two}');
    }
  }
});

test('an excluded key after joined quotes stays visible', () => {
  for (const start of ['', 'export MODE=dev ']) {
    const text = `${start}A_KEY="first""second" PUBLIC_KEY=shown`;
    const ranges = findSecretRanges(text, ['*KEY*'], ['PUBLIC*'], '.env');
    assert.deepEqual(ranges.map((range) => text.slice(range.start, range.end)), ['first""second']);
  }
});

test('an exact table name covers its fields and sub-tables', () => {
  const text = '["credentials"]\na = "zz1"\n[credentials.db]\nb = "zz2"\n[n]\nc = "vis"';
  const ranges = findSecretRanges(text, ['credentials'], [], 'a.toml');
  assert.deepEqual(ranges.map((range) => text.slice(range.start, range.end)), ['zz1', 'zz2']);
});

test('a dot inside a quoted TOML name does not split it', () => {
  const text = '["a.b"]\nn = "vis"\n[a."c.d"]\nn = "zz1"\n["x.y".a]\nn = "zz2"';
  const ranges = findSecretRanges(text, ['a'], [], 'a.toml');
  assert.deepEqual(ranges.map((range) => text.slice(range.start, range.end)), ['zz1', 'zz2']);
});

test('patterns that start with a slash or ./ match only that path', () => {
  for (const pattern of ['/.env', './.env']) {
    assert.equal(matchesFilePattern('.env', pattern), true);
    assert.equal(matchesFilePattern('apps/.env', pattern), false);
  }
});

test('paths match across separators and letter case', () => {
  assert.equal(matchesFilePattern('Apps\\Web\\.ENV', 'apps/**/.env'), true);
  assert.equal(matchesFilePattern('apps/web/x/.env', 'apps/*/.env'), false);
  assert.equal(matchesFilePattern('apps/webenv', '**/env'), false);
});

test('long lines and hostile patterns do not stall scanning', () => {
  const started = Date.now();
  assert.equal(matchesKey('a'.repeat(200), [`${'*a'.repeat(20)}*b`]), false);
  for (const fileName of ['.env', 'a.json', 'a.yaml', 'a.toml', 'a.sh']) {
    findSecretRanges(`keys:${'\n  - "x'.repeat(20000)}`, DEFAULT_KEYS, [], fileName);
    findSecretRanges(`keys:${'\n  - [x'.repeat(20000)}`, DEFAULT_KEYS, [], fileName);
    for (const unit of ['a', '"', ' ', '{', '[', '\\', '# ', '\nKEY="', '\nKEY=[', '\nKEY=a\\', '\nkeys:\n  - "', '\n  - [']) {
      findSecretRanges(unit.repeat(20000), DEFAULT_KEYS, [], fileName);
    }
  }
  findSecretRanges(`{${'"key":"a",'.repeat(50000)}"n":1}`, DEFAULT_KEYS, [], 'a.json');
  findSecretRanges(`{"a"${' // x'.repeat(5000)}\n${'/* * */ '.repeat(5000)}`, DEFAULT_KEYS, [], 'a.json');
  findSecretRanges(`A_KEY="$(${'<<X '.repeat(20000)}`, DEFAULT_KEYS, [], 'a.sh');
  findSecretRanges('A_KEY=$((1<<x))\n'.repeat(20000), DEFAULT_KEYS, [], 'a.sh');
  findSecretRanges(`x: [${'a="b, '.repeat(20000)}c]`, DEFAULT_KEYS, [], 'a.yaml');
  findSecretRanges(`x: [${'a=b, '.repeat(50000)}c]`, DEFAULT_KEYS, [], 'a.yaml');
  findSecretRanges(`keys: [${'a :"b" '.repeat(100000)}]`, DEFAULT_KEYS, [], 'a.yaml');
  findSecretRanges('A_KEY=a '.repeat(20000), DEFAULT_KEYS, [], '.env');
  assert.ok(Date.now() - started < 10000);
});
