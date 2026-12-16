"""Convert the private Google Forms export and private corrections to an import file."""
import argparse
import csv
import datetime
import json
import os
import re
import unicodedata

STATUS = {'yes', 'pending', 'no'}


def key(name):
    return ''.join(unicodedata.normalize('NFKC', name).split()).lower()


def timestamp(value):
    match = re.fullmatch(r'(\d{4}/\d{2}/\d{2}) (\d{1,2}):(\d{2}):(\d{2}) (午前|午後) GMT\+9', value.strip())
    if not match:
        raise ValueError('回答日時の形式が変わっています。')
    date, hour, minute, second, period = match.groups()
    hour = int(hour) % 12 + (12 if period == '午後' else 0)
    return datetime.datetime.fromisoformat(date.replace('/', '-') + f'T{hour:02}:{minute}:{second}')


def attendance(value, accepted):
    if value in accepted:
        return 'yes'
    return 'no' if value == '欠席します' else 'pending'


def prepare(csv_path, corrections):
    with open(csv_path, encoding='utf-8-sig', newline='') as source:
        header, *rows = csv.reader(source)
    if len(header) < 11 or header[0] != 'タイムスタンプ' or '【掲載内容】クラス' not in header[6]:
        raise ValueError('出欠確認フォームのCSVを選択してください。')
    roster = {}
    for row in sorted((row for row in rows if any(row)), key=lambda row: timestamp(row[0])):
        name = row[1].strip()
        if not key(name):
            raise ValueError('氏名のない回答があります。')
        person = roster.setdefault(key(name), {'name': name, 'className': '', 'club': '', 'comments': []})
        for index, field in [(6, 'className'), (8, 'club')]:
            if row[index].strip():
                person[field] = row[index].strip()
        for index in [4, 10]:
            comment = row[index].strip()
            if comment and comment not in person['comments']:
                person['comments'].append(comment)
        person['first'] = attendance(row[2].strip(), {'はい、参加します'})
        person['second'] = attendance(row[3].strip(), {'参加します', '２次会から参加します'})
    for person in roster.values():
        person['comment'] = '\n\n'.join(person.pop('comments'))
    for action in ('add', 'update'):
        for item in corrections.get(action, []):
            name, first, second = item
            name_key = key(name)
            if not name_key or first not in STATUS or second not in STATUS or (name_key in roster) != (action == 'update'):
                raise ValueError('追加・変更データの氏名または出欠を確認してください。')
            person = roster.setdefault(name_key, {'name': name, 'className': '', 'club': '', 'comment': ''})
            person.update(first=first, second=second)
    return list(roster.values())


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('csv')
    parser.add_argument('corrections')
    parser.add_argument('output', help='公開・Git管理対象外の出力先')
    args = parser.parse_args()
    with open(args.corrections, encoding='utf-8') as source:
        people = prepare(args.csv, json.load(source))
    with os.fdopen(os.open(args.output, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'w', encoding='utf-8') as output:
        json.dump({'people': people}, output, ensure_ascii=False, indent=2)
    print(f'{len(people)}名の初期名簿を作成しました。')
