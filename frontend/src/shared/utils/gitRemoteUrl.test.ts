import { expect, it } from 'vitest';
import { gitUrlToWebUrl, remoteFolderUrl } from './gitRemoteUrl';

it.each([
  ['git@github.com:plant/line.git', 'https://github.com/plant/line'],
  ['deploy@git.example.com:/plant/line.git', 'https://git.example.com/plant/line'],
  ['ssh://git@git.example.com:2222/plant/line.git', 'https://git.example.com/plant/line'],
  [' https://github.com/plant/line.git\n', 'https://github.com/plant/line'],
  ['https://engineer:secret@github.com/plant/line', 'https://github.com/plant/line'],
  ['http://server:8080/plant/line.git/', 'http://server:8080/plant/line'],
  ['C:\\Projects\\Line', ''],
  ['/srv/line.git', ''],
  ['', ''],
])('opens %s as %s', (remote, web) => {
  expect(gitUrlToWebUrl(remote)).toBe(web);
});

it('links to a folder on a branch', () => {
  const web = 'https://github.com/plant/line';
  expect(remoteFolderUrl(web, 'feature/new #2', 'Main folder/R&D')).toBe(`${web}/tree/feature/new%20%232/Main%20folder/R%26D`);
  expect(remoteFolderUrl(web, 'main', '')).toBe(web);
});
