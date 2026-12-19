# Supplier registration form

Task: a one-screen form where a Finnish company registers as a supplier. The form checks what the
person typed and says, next to each field and in the person's language, what is wrong. No sign-in.
Nothing is sent or stored. It must work at 1280 pixels wide.

The page has:

- Two language buttons with ids `lang-en` and `lang-fi`. The page opens in English. The chosen
  language decides the language of every message under a field.
- A text field with id `company` (company name, required) and under it an element with id
  `company-error`.
- A text field with id `business-id` (Finnish Business ID, "Y-tunnus", required) and under it an
  element with id `business-id-error`. The check digit is checked, and a wrong check digit gets a
  different message than a value of the wrong shape. A right value: 0737546-2.
- A button with id `save` and an element with id `result`.

Pressing `save` checks both fields. Each error element holds the message of its field, and is empty
when the field is right. When both fields are right, `result` shows a short confirmation; otherwise
it is empty. The fields are empty when the page opens. The rules are written once, as data.

Pass = a Business ID with a wrong check digit gets the check-digit message in English and then in
Finnish, an empty company name gets a message, a right form shows the confirmation, and the page
has no check-digit arithmetic of its own.
