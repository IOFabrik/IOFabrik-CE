import type { ACDPreviewXMLProjectionRequest } from '../../../../bindings/iofabrik/services/models';

/** Controlled bridge fixture. Strict whole-original validation is covered in Go. */
export function projectCapturedXMLFixture(contentBase64: string, request: ACDPreviewXMLProjectionRequest) {
  const text = Buffer.from(contentBase64, 'base64').toString('utf8').replace(/^\uFEFF/, '');
  const header = text.match(/^\s*(?:<\?xml[^?]*\?>\s*)?(<([A-Za-z_][\w:.-]*)\b[^>]*>)/);
  if (!header) throw new Error('INVALID_XML: Captured XML is invalid.');
  if (request.kind === 'header' || request.kind === 'metadata' && !request.selectedPaths.length) {
    return fixturePromise(header[1].replace(/\/?\s*>$/, '/>'));
  }
  const document = new DOMParser().parseFromString(text, 'application/xml');
  if (document.querySelector('parsererror')) throw new Error('INVALID_XML: Captured XML is invalid.');
  const root = document.documentElement;
  const output = document.implementation.createDocument('', root.tagName);
  const copyAttributes = (from: Element, to: Element, schema = false) => {
    for (const attr of from.attributes) if (!schema || !['Value', 'ForceValue', 'Radix'].includes(attr.name)) to.setAttribute(attr.name, attr.value);
  };
  copyAttributes(root, output.documentElement);
  const clone = (element: Element, parent: Element, path: string, keepText: boolean, schema = false) => {
    const target = output.createElement(element.tagName);
    copyAttributes(element, target, schema);
    parent.appendChild(target);
    for (const child of element.childNodes) {
      if (child.nodeType === Node.ELEMENT_NODE) {
        const next = child as Element;
        const childPath = path ? `${path}/${next.tagName}` : next.tagName;
        const textSubtree = keepText || ['Description', 'RevisionNote', 'AdditionalHelpText'].includes(next.tagName);
        const include = request.kind !== 'metadata' || request.selectedPaths.some(selected => selected === childPath || selected.startsWith(`${childPath}/`));
        if (schema && next.tagName === 'Element') continue;
        if (include) clone(next, target, childPath, textSubtree, schema);
      } else if (keepText && !schema) target.appendChild(output.importNode(child, true));
    }
    return target;
  };
  if (request.kind === 'metadata') {
    for (const child of root.children) if (request.selectedPaths.some(path => path === child.tagName || path.startsWith(`${child.tagName}/`))) {
      clone(child, output.documentElement, child.tagName, false);
    }
  } else if (request.kind === 'properties') {
    const paths: Record<string, readonly string[]> = {
      controller: ['Controller', 'Controller/Description'], program: ['Description'], aoi: ['Description', 'RevisionNote', 'AdditionalHelpText'],
      task: ['Description', 'EventInfo', 'ScheduledPrograms', 'ScheduledPrograms/ScheduledProgram'],
      module: ['Description', 'EKey', 'Ports', 'Ports/Port', 'Ports/Port/Bus', 'Communications', 'Communications/ConfigTag',
        'Communications/Connections', 'Communications/Connections/Connection', 'Communications/Connections/Connection/InputTag', 'Communications/Connections/Connection/OutputTag'],
    };
    const visit = (from: Element, to: Element, path = '', full = false) => {
      for (const child of from.childNodes) {
        if (child.nodeType !== Node.ELEMENT_NODE) { if (full) to.appendChild(output.importNode(child, true)); continue; }
        const element = child as Element, next = path ? `${path}/${element.tagName}` : element.tagName;
        if (!full && !paths[request.propertyKind]?.includes(next)) continue;
        const selected = output.createElement(element.tagName); copyAttributes(element, selected); to.appendChild(selected);
        visit(element, selected, next, full || ['Description', 'RevisionNote', 'AdditionalHelpText'].includes(element.tagName));
      }
    };
    visit(root, output.documentElement);
  } else if (request.kind === 'declaration' || request.kind === 'declaration-schema') {
    const kind = { tag: 'Tag', parameter: 'Parameter', localTag: 'LocalTag' }[request.declarationKind];
    const candidates = [...root.getElementsByTagName(kind ?? '')].filter(element => element.getAttribute('Name') === request.name);
    if (candidates.length !== 1) throw new Error('PREVIEW_PROJECTION_UNAVAILABLE: Selected declaration is unavailable.');
    const parent = output.createElement(candidates[0].parentElement!.tagName); output.documentElement.appendChild(parent);
    clone(candidates[0], parent, '', true, request.kind === 'declaration-schema');
  } else {
    for (const child of root.children) clone(child, output.documentElement, child.tagName, false, true);
  }
  return fixturePromise(new XMLSerializer().serializeToString(output));
}

function fixturePromise(text: string) {
  const pending = Promise.resolve(Buffer.from(text).toString('base64'));
  return Object.assign(pending, { cancelOn: (_signal: AbortSignal) => pending });
}
