import { mentionSuggestions } from '../shared/mentions.js';

export function bindMentionCompletion(input, getPeople, getSenderId, getLabel) {
  const list = document.createElement('div');
  list.className = 'mention-suggestions';
  list.id = 'mention-suggestions';
  list.setAttribute('role', 'listbox');
  list.hidden = true;
  input.closest('.composer').prepend(list);
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-controls', list.id);
  let suggestions = null;
  let draft = '';
  let selected = 0;

  function close() {
    suggestions = null;
    list.hidden = true;
    input.removeAttribute('aria-activedescendant');
  }
  function paint() {
    list.replaceChildren();
    list.setAttribute('aria-label', getLabel());
    suggestions.matches.forEach((person, index) => {
      const option = document.createElement('div');
      option.id = `mention-option-${index}`;
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', String(index === selected));
      option.textContent = person.name;
      option.addEventListener('pointerdown', (event) => event.preventDefault());
      option.addEventListener('mousedown', (event) => event.preventDefault());
      option.addEventListener('click', () => choose(index));
      list.append(option);
    });
    list.hidden = false;
    input.setAttribute('aria-activedescendant', `mention-option-${selected}`);
  }
  function update() {
    if (input.selectionStart !== input.selectionEnd) return close();
    draft = input.value;
    suggestions = mentionSuggestions(draft, input.selectionStart, getPeople(), getSenderId());
    if (!suggestions) return close();
    selected = 0;
    paint();
  }
  function isCurrent() {
    return suggestions && draft === input.value
      && suggestions.cursor === input.selectionStart && suggestions.cursor === input.selectionEnd;
  }
  function choose(index) {
    if (!isCurrent()) return close();
    const { at, end, matches } = suggestions;
    input.setRangeText(`@${matches[index].name.trim()} `, at, end, 'end');
    input.focus();
    input.dispatchEvent(new Event('input', { bubbles: true }));
    close();
  }
  input.addEventListener('input', (event) => {
    if (event.isComposing) close();
    else update();
  });
  input.addEventListener('compositionend', update);
  input.addEventListener('click', update);
  input.addEventListener('select', () => {
    if (!isCurrent()) close();
  });
  input.addEventListener('blur', close);
  input.addEventListener('keydown', (event) => {
    if (event.isComposing) return;
    if (!isCurrent()) return close();
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
      return;
    }
    if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      list.children[selected].setAttribute('aria-selected', 'false');
      selected = (selected + (event.key === 'ArrowDown' ? 1 : -1) + suggestions.matches.length) % suggestions.matches.length;
      const option = list.children[selected];
      option.setAttribute('aria-selected', 'true');
      input.setAttribute('aria-activedescendant', option.id);
      option.scrollIntoView({ block: 'nearest' });
    } else if (event.key === 'Enter' || event.key === 'Tab') {
      event.preventDefault();
      event.stopImmediatePropagation();
      choose(selected);
    }
  });
  input.addEventListener('keyup', (event) => {
    if (!event.isComposing && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) update();
  });
}
