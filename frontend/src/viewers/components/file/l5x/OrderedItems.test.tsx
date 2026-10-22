import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import OrderedItems from './OrderedItems';

describe('ordered collection tables', () => {
  it('shows summary and additional columns without reading collapsed descendants', () => {
    const readDetails = vi.fn((name: string) => `Details for ${name}`);
    const items = [{ name: 'First', scope: 'MainProgram' }, { name: 'Second', scope: 'OtherProgram' }];
    render(<OrderedItems items={items} label="Watch entries" summaryHeader="Tag" summary={item => item.name}
      columns={[{ header: 'Source scope', render: item => item.scope }]}>
      {item => <p>{readDetails(item.name)}</p>}
    </OrderedItems>);

    const collection = within(screen.getByRole('region', { name: 'Watch entries' }));
    expect(collection.getAllByRole('columnheader').map(header => header.textContent)).toEqual(['Tag', 'Source scope']);
    expect(collection.getByRole('cell', { name: 'MainProgram' })).toBeVisible();
    expect(collection.getByRole('cell', { name: 'OtherProgram' })).toBeVisible();
    expect(readDetails).not.toHaveBeenCalled();

    const first = collection.getByRole('button', { name: '1. First', expanded: false });
    fireEvent.click(first);
    expect(first).toHaveAttribute('aria-expanded', 'true');
    const details = document.getElementById(first.getAttribute('aria-controls')!);
    expect(details).toHaveTextContent('Details for First');
    expect(collection.queryByText('Details for Second')).not.toBeInTheDocument();

    fireEvent.click(collection.getByRole('button', { name: '2. Second' }));
    expect(first).toHaveAttribute('aria-expanded', 'false');
    expect(collection.queryByText('Details for First')).not.toBeInTheDocument();
    expect(collection.getByText('Details for Second')).toBeVisible();
    fireEvent.click(collection.getByRole('button', { name: '2. Second' }));
    expect(collection.queryByText('Details for Second')).not.toBeInTheDocument();
  });

  it('pages direct rows in source order and resets the page and expansion after refresh', () => {
    const items = Array.from({ length: 120 }, (_, index) => ({ name: `Item${index}` }));
    const props = { label: 'Entries', summary: (item: { name: string }) => item.name };
    const { rerender } = render(<OrderedItems {...props} items={items}>
      {item => <p>Details for {item.name}</p>}
    </OrderedItems>);
    const collection = within(screen.getByRole('region', { name: 'Entries' }));
    const pages = within(collection.getByRole('navigation', { name: 'Entries pages' }));
    expect(collection.getByRole('columnheader', { name: 'Entry' })).toBeVisible();
    expect(collection.getAllByRole('button', { expanded: false })).toHaveLength(50);
    expect(collection.queryByRole('button', { name: '51. Item50' })).not.toBeInTheDocument();
    expect(pages.getByRole('button', { name: 'Previous' })).toBeDisabled();
    fireEvent.click(pages.getByRole('button', { name: 'Next' }));
    expect(collection.getAllByRole('button', { expanded: false })[0]).toHaveAccessibleName('51. Item50');
    expect(collection.getByText('Page 2 of 3')).toBeVisible();
    fireEvent.click(collection.getByRole('button', { name: '51. Item50' }));
    expect(collection.getByText('Details for Item50')).toBeVisible();

    rerender(<OrderedItems {...props} items={[...items].reverse()}>
      {item => <p>Details for {item.name}</p>}
    </OrderedItems>);
    expect(collection.getByText('Page 1 of 3')).toBeVisible();
    expect(collection.queryByText('Details for Item50')).not.toBeInTheDocument();
    expect(collection.getByRole('button', { name: '1. Item119', expanded: false })).toBeVisible();
  });

  it('renders complete records without disclosure buttons when there are no details', () => {
    const { rerender } = render(<OrderedItems items={[{ name: 'Temperature', scope: 'MainProgram' }]}
      label="Watch tags" summaryHeader="Tag" summary={item => item.name}
      columns={[{ header: 'Source scope', render: item => item.scope }]} />);
    const collection = within(screen.getByRole('region', { name: 'Watch tags' }));
    expect(collection.getByRole('cell', { name: /Temperature/ })).toBeVisible();
    expect(collection.getByRole('cell', { name: 'MainProgram' })).toBeVisible();
    expect(collection.queryByRole('button')).not.toBeInTheDocument();
    rerender(<OrderedItems items={[]} label="Watch tags" summaryHeader="Tag" summary={() => ''} />);
    expect(collection.getByRole('table')).toBeVisible();
    expect(collection.getByText('None')).toBeVisible();
    expect(collection.queryByRole('button')).not.toBeInTheDocument();
  });
});
