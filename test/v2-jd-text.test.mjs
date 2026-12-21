import test from 'node:test';
import assert from 'node:assert/strict';
import { jdText } from '../web/v2/jd-text.js';

test('HTML source pasted as a JD becomes plain lines', () => {
  const html =
    '<p style="font-family: Arial;">Associate</p> <p style="margin: 0px"><span style="color: rgb(0,0,0)">Roles and responsibilities:</span><br style="x"><span>Create systems design</span><br><span>Java &amp; SQL&nbsp;&#8211; Oracle</span></p>';
  assert.equal(jdText(html), 'Associate\nRoles and responsibilities:\nCreate systems design\nJava & SQL – Oracle');
  assert.equal(jdText('<ul><li>One</li><li>Two</li></ul>'), '- One\n\n- Two');
});

test('plain text, including a lone angle bracket, is left unchanged', () => {
  for (const text of ['Requires C++ and 3 < 5 years', 'Line one\n\n  indented']) assert.equal(jdText(text), text);
});
